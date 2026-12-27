import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type CampaignDonation } from '@prisma/client';
import { isUUID } from 'class-validator';
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { generateVietQrPng } from '../orders/helpers/vietqr.helper';
import { PrismaService } from '../prisma/prisma.service';
import { writeDonationExport } from './campaign-donations-excel';
import {
  CAMPAIGN_STUDENT_ID_PATTERN,
  MAX_CAMPAIGN_TRANSFER_CONTENT_LENGTH,
  MIN_CAMPAIGN_DONATION,
  hasBankEvidence,
  type CampaignDonationExportQueryDto,
  type CampaignDonationLedgerSearchDto,
  type CampaignDonationPaginationDto,
  type CampaignDonationsQueryDto,
  type ConfirmCampaignDonationDto,
  type CreateCampaignDonationDto,
} from './campaign-donations.dto';

type Recipient = Pick<
  CampaignDonation,
  'bankCode' | 'bankName' | 'accountNumber' | 'accountName'
>;

const adminSelection = {
  id: true,
  transferCode: true,
  transferContent: true,
  amount: true,
  status: true,
  donorType: true,
  fullName: true,
  studentId: true,
  studentClass: true,
  studentEmail: true,
  createdAt: true,
  confirmedAt: true,
  bankTransactionRef: true,
} satisfies Prisma.CampaignDonationSelect;

type AdminDonation = Prisma.CampaignDonationGetPayload<{
  select: typeof adminSelection;
}>;

const statusSelection = {
  transferCode: true,
  transferContent: true,
  amount: true,
  status: true,
} satisfies Prisma.CampaignDonationSelect;

const ledgerDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const asAdminDonation = (record: AdminDonation) => ({
  ...record,
  transferDate: ledgerDate.format(record.createdAt),
});

export type DonationExportRow = ReturnType<typeof asAdminDonation>;

function maskedDonorName(fullName: string | null): string | null {
  const words = fullName?.trim().split(/\s+/);
  if (!words || words.length < 2) return null;

  const lastWord = words[words.length - 1];
  const nameWord = /^\p{L}[\p{L}\p{M}]*(?:[-'’]\p{L}[\p{L}\p{M}]*)*$/u;
  return nameWord.test(lastWord) ? '*** ' + lastWord : null;
}

const sha256 = (input: string) =>
  createHash('sha256').update(input).digest('hex');
const isDuplicate = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === 'P2002';

const normalizeMemoPart = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^A-Za-z0-9]/g, '');

@Injectable()
export class CampaignDonationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  getConfig() {
    return {
      enabled: Boolean(this.getReceiver()),
      minAmount: MIN_CAMPAIGN_DONATION,
      studentEmailSupported: true,
    };
  }

  async create(
    idempotencyKey: string | undefined,
    input: CreateCampaignDonationDto,
  ) {
    if (!idempotencyKey || !isUUID(idempotencyKey, '4')) {
      throw new BadRequestException('Thiếu mã gửi hợp lệ. Vui lòng thử lại.');
    }
    const receiver = this.getReceiver();
    if (!receiver) {
      throw new ServiceUnavailableException('Chiến dịch chưa mở nhận ủng hộ.');
    }

    const donor = this.readDonor(input);
    const studentEmail =
      donor.donorType === 'student' ? input.studentEmail?.trim() : undefined;
    const idempotencyHash = sha256(idempotencyKey.toLowerCase());
    // JSON omits an undefined email, preserving fingerprints of older requests.
    const requestHash = sha256(
      JSON.stringify({ amount: input.amount, ...donor, studentEmail }),
    );
    const findPrevious = () =>
      this.prisma.campaignDonation.findUnique({ where: { idempotencyHash } });
    const previous = await findPrevious();
    if (previous) return this.replay(previous, requestHash, receiver.secret);

    const transferContent =
      donor.donorType === 'student'
        ? this.studentTransferContent(
            donor.studentId,
            donor.studentClass,
            donor.fullName,
          )
        : null;
    try {
      const donation = await this.prisma.campaignDonation.create({
        data: {
          ...donor,
          studentEmail: studentEmail ?? null,
          ...receiver.recipient,
          amount: input.amount,
          transferCode: `XTN27${randomBytes(8).toString('hex').toUpperCase()}`,
          transferContent,
          idempotencyHash,
          requestHash,
        },
      });
      return this.receipt(donation, receiver.secret);
    } catch (error) {
      if (!isDuplicate(error)) throw error;
      const concurrent = await findPrevious();
      if (concurrent)
        return this.replay(concurrent, requestHash, receiver.secret);
      // The other possible collision is a randomly generated transfer code.
      throw new ServiceUnavailableException(
        'Chưa tạo được mã chuyển khoản. Vui lòng thử lại.',
      );
    }
  }

  async getStatus(id: string, authorization: string | undefined) {
    const secret = this.getStatusSecret();
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(
      authorization ?? '',
    )?.[1];
    if (
      !secret ||
      !token ||
      !timingSafeEqual(
        Buffer.from(token),
        Buffer.from(this.statusToken(id.toLowerCase(), secret)),
      )
    ) {
      throw new NotFoundException('Không tìm thấy khoản ủng hộ.');
    }
    const result = await this.prisma.campaignDonation.findUnique({
      where: { id, deletedAt: null },
      select: statusSelection,
    });
    if (!result) throw new NotFoundException('Không tìm thấy khoản ủng hộ.');
    const { transferContent, ...status } = result;
    return transferContent ? { ...status, transferContent } : status;
  }

  async getLedger({ page = 1, limit = 10 }: CampaignDonationPaginationDto) {
    const where: Prisma.CampaignDonationWhereInput = {
      status: 'CONFIRMED',
      confirmedAt: { not: null },
      deletedAt: null,
    };
    const [rows, totals] = await this.prisma.$transaction(
      [
        this.prisma.campaignDonation.findMany({
          where,
          skip: (page - 1) * limit,
          take: limit,
          orderBy: [{ confirmedAt: 'desc' }, { id: 'desc' }],
          select: {
            confirmedAt: true,
            createdAt: true,
            amount: true,
            fullName: true,
          },
        }),
        this.prisma.campaignDonation.aggregate({
          where,
          _count: { _all: true },
          _sum: { amount: true },
        }),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    const total = totals._count._all;
    return {
      data: rows.map(({ confirmedAt, createdAt, amount, fullName }) => ({
        // The query includes only confirmed rows with a confirmation timestamp.
        confirmedDate: ledgerDate.format(confirmedAt!),
        transferDate: ledgerDate.format(createdAt),
        amount,
        donorDisplayName: maskedDonorName(fullName),
      })),
      meta: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
        totalAmount: totals._sum.amount ?? 0,
      },
    };
  }

  async searchLedger(query: CampaignDonationLedgerSearchDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const value = query.search.trim();
    const name = value.normalize('NFD').toLowerCase();
    const studentMatch = CAMPAIGN_STUDENT_ID_PATTERN.test(value)
      ? Prisma.sql`OR lower(student_id) = ${value.toLowerCase()}`
      : Prisma.empty;
    // Decomposing accents allows Vietnamese case matching even with the C locale.
    // Đ does not decompose, so fold it explicitly.
    const matched = Prisma.sql`
      FROM campaign_2027_donations
      WHERE status = 'CONFIRMED' AND deleted_at IS NULL AND confirmed_at IS NOT NULL
        AND (
          lower(translate(normalize(full_name, NFD), 'Đ', 'đ')) COLLATE "C" = ${name}
          ${studentMatch}
        )
    `;
    const [rows, [totals]] = await this.prisma.$transaction(
      [
        this.prisma.$queryRaw<
          {
            confirmedAt: Date;
            createdAt: Date;
            amount: number;
            fullName: string | null;
          }[]
        >`
          SELECT confirmed_at AS "confirmedAt", created_at AS "createdAt",
            amount, full_name AS "fullName"
          ${matched}
          ORDER BY confirmed_at DESC, id DESC
          LIMIT ${limit} OFFSET ${(page - 1) * limit}
        `,
        this.prisma.$queryRaw<[{ total: bigint; totalAmount: bigint }]>`
          SELECT COUNT(*) AS total, COALESCE(SUM(amount), 0) AS "totalAmount"
          ${matched}
        `,
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    const total = Number(totals.total);
    return {
      data: rows.map(({ confirmedAt, createdAt, amount, fullName }) => ({
        confirmedDate: ledgerDate.format(confirmedAt),
        confirmedAt: confirmedAt.toISOString(),
        transferDate: ledgerDate.format(createdAt),
        amount,
        donorDisplayName: maskedDonorName(fullName),
      })),
      meta: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
        totalAmount: Number(totals.totalAmount),
      },
    };
  }

  async list(query: CampaignDonationsQueryDto) {
    const { page = 1, limit = 20, status } = query;
    const search = query.search?.trim();
    const where: Prisma.CampaignDonationWhereInput = {
      status,
      deletedAt: null,
    };
    if (search) {
      const contains: Prisma.StringFilter = {
        contains: search,
        mode: 'insensitive',
      };
      where.OR = [
        { transferCode: contains },
        { transferContent: contains },
        { studentId: contains },
        { fullName: contains },
      ];
      const normalizedName = normalizeMemoPart(search);
      if (normalizedName && normalizedName !== search) {
        where.OR.push({
          transferContent: { ...contains, contains: normalizedName },
        });
      }
    }
    const campaignTotals = this.prisma.campaignDonation.groupBy({
      by: ['status'],
      where: { deletedAt: null },
      _count: { _all: true },
      _sum: { amount: true },
    });
    const [data, total, groups] = await this.prisma.$transaction(
      [
        this.prisma.campaignDonation.findMany({
          where,
          skip: (page - 1) * limit,
          take: limit,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: adminSelection,
        }),
        this.prisma.campaignDonation.count({ where }),
        campaignTotals,
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    const confirmed = groups.find((group) => group.status === 'CONFIRMED');
    const pending = groups.find((group) => group.status === 'PENDING');
    const confirmedCount = confirmed?._count._all ?? 0;
    const pendingCount = pending?._count._all ?? 0;
    return {
      data: data.map(asAdminDonation),
      meta: { page, limit, total, pages: Math.ceil(total / limit) },
      summary: {
        totalCount: confirmedCount + pendingCount,
        confirmedCount,
        confirmedAmount: confirmed?._sum.amount ?? 0,
        pendingCount,
        pendingAmount: pending?._sum.amount ?? 0,
      },
    };
  }

  async exportDonations({ status }: CampaignDonationExportQueryDto) {
    const donations = await this.prisma.campaignDonation.findMany({
      where: { deletedAt: null, status },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: adminSelection,
    });
    return writeDonationExport(donations.map(asAdminDonation));
  }

  async confirm(
    id: string,
    input: ConfirmCampaignDonationDto,
    actor: string | undefined,
  ) {
    const confirmedBy = this.requireActor(actor);
    const bankTransactionRef =
      input.bankTransactionRef?.trim().toUpperCase() ?? null;

    const getDonation = () =>
      this.prisma.campaignDonation.findUnique({
        where: { id, deletedAt: null },
        select: adminSelection,
      });
    const donation = await getDonation();
    if (!donation) throw new NotFoundException('Không tìm thấy khoản ủng hộ.');
    if (hasBankEvidence(input)) {
      if (
        !bankTransactionRef ||
        !/^[A-Z0-9][A-Z0-9._:/-]{0,119}$/.test(bankTransactionRef)
      ) {
        throw new BadRequestException('Mã giao dịch ngân hàng không hợp lệ.');
      }
      if (
        donation.amount !== input.amount ||
        (donation.transferContent ?? donation.transferCode) !==
          input.transferCode?.trim()
      ) {
        throw new ConflictException('Mã chuyển khoản hoặc số tiền không khớp.');
      }
    }
    if (donation.status === 'CONFIRMED') {
      if (
        !bankTransactionRef ||
        donation.bankTransactionRef === bankTransactionRef
      )
        return asAdminDonation(donation);
      throw new ConflictException('Khoản ủng hộ này đã được xác nhận.');
    }

    try {
      await this.prisma.campaignDonation.updateMany({
        where: { id, status: 'PENDING', deletedAt: null },
        data: {
          status: 'CONFIRMED',
          bankTransactionRef,
          confirmedBy,
          confirmedAt: new Date(),
        },
      });
    } catch (error) {
      if (isDuplicate(error)) {
        throw new ConflictException('Mã giao dịch ngân hàng đã được sử dụng.');
      }
      throw error;
    }

    const current = await getDonation();
    if (
      current?.status !== 'CONFIRMED' ||
      (bankTransactionRef !== null &&
        current.bankTransactionRef !== bankTransactionRef)
    ) {
      throw new ConflictException(
        'Khoản ủng hộ đã thay đổi. Vui lòng tải lại danh sách.',
      );
    }
    return asAdminDonation(current);
  }

  async remove(id: string, actor: string | undefined) {
    const deletedBy = this.requireActor(actor);
    const { count } = await this.prisma.campaignDonation.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date(), deletedBy },
    });
    if (
      count === 0 &&
      !(await this.prisma.campaignDonation.findUnique({
        where: { id },
        select: { id: true },
      }))
    ) {
      throw new NotFoundException('Không tìm thấy khoản ủng hộ.');
    }
  }

  private requireActor(actor: string | undefined) {
    if (!actor || !isUUID(actor)) {
      throw new UnauthorizedException('Không xác định được quản trị viên.');
    }
    return actor;
  }

  private readDonor(input: CreateCampaignDonationDto) {
    const fullName = input.fullName?.trim() || null;
    if (input.donorType === 'guest') {
      return {
        donorType: input.donorType,
        fullName,
        studentId: null,
        studentClass: null,
      };
    }
    const studentId = input.studentId?.trim();
    const studentClass = input.studentClass?.trim();
    if (
      !fullName ||
      fullName.length < 2 ||
      !studentId ||
      !CAMPAIGN_STUDENT_ID_PATTERN.test(studentId) ||
      !studentClass ||
      studentClass.length < 2
    ) {
      throw new BadRequestException(
        'Vui lòng nhập họ tên, mã số sinh viên và lớp hợp lệ.',
      );
    }
    return { donorType: input.donorType, fullName, studentId, studentClass };
  }

  private studentTransferContent(
    studentId: string,
    studentClass: string,
    fullName: string,
  ) {
    const classPart = normalizeMemoPart(studentClass);
    const namePart = normalizeMemoPart(fullName);
    const transferContent = `${studentId}_${classPart}_${namePart}_UngHoXTN2027`;
    if (
      !classPart ||
      !namePart ||
      transferContent.length > MAX_CAMPAIGN_TRANSFER_CONTENT_LENGTH
    ) {
      throw new BadRequestException({
        code: 'CAMPAIGN_2027_TRANSFER_CONTENT_INVALID',
        message:
          'Họ tên và lớp phải tạo được nội dung chuyển khoản hợp lệ, tối đa 95 ký tự cả mã số sinh viên.',
      });
    }
    return transferContent;
  }

  private getReceiver(): { recipient: Recipient; secret: string } | undefined {
    if (this.config.get<string>('CAMPAIGN_2027_DONATIONS_ENABLED') !== 'true')
      return;
    const secret = this.getStatusSecret();
    const bankCode = this.config
      .get<string>('CAMPAIGN_2027_VIETQR_BANK_CODE')
      ?.trim();
    const bankName = this.config
      .get<string>('CAMPAIGN_2027_VIETQR_BANK_NAME')
      ?.trim();
    const accountNumber = this.config
      .get<string>('CAMPAIGN_2027_VIETQR_ACCOUNT_NO')
      ?.trim();
    const accountName = this.config
      .get<string>('CAMPAIGN_2027_VIETQR_ACCOUNT_NAME')
      ?.trim();
    if (
      !secret ||
      !bankCode ||
      !/^\d{6}$/.test(bankCode) ||
      !bankName ||
      bankName.length > 120 ||
      !accountNumber ||
      !/^[A-Za-z0-9]{1,19}$/.test(accountNumber) ||
      !accountName ||
      accountName.length > 120
    )
      return;
    return {
      recipient: { bankCode, bankName, accountNumber, accountName },
      secret,
    };
  }

  private getStatusSecret() {
    const secret = this.config
      .get<string>('CAMPAIGN_2027_STATUS_SECRET')
      ?.trim();
    return secret && Buffer.byteLength(secret) >= 32 ? secret : undefined;
  }

  private statusToken(id: string, secret: string) {
    return createHmac('sha256', secret)
      .update(`campaign-2027-receipt:${id}`)
      .digest('base64url');
  }

  private replay(
    donation: CampaignDonation,
    requestHash: string,
    secret: string,
  ) {
    if (donation.deletedAt) {
      throw new ConflictException({
        code: 'CAMPAIGN_2027_DONATION_REMOVED',
        message: 'Khoản ủng hộ đã bị xóa. Vui lòng gửi khoản ủng hộ mới.',
      });
    }
    if (donation.requestHash !== requestHash) {
      throw new ConflictException(
        'Mã gửi đã được dùng cho một khoản ủng hộ khác.',
      );
    }
    return this.receipt(donation, secret);
  }

  private async receipt(donation: CampaignDonation, secret: string) {
    const {
      id,
      transferCode,
      transferContent,
      amount,
      status,
      bankCode,
      bankName,
      accountNumber,
      accountName,
    } = donation;
    const qr = new URL(
      `https://img.vietqr.io/image/${bankCode}-${accountNumber}-compact2.png`,
    );
    qr.searchParams.set('amount', String(amount));
    qr.searchParams.set('addInfo', transferCode);
    qr.searchParams.set('accountName', accountName);
    const qrUrl = transferContent
      ? `data:image/png;base64,${(
          await generateVietQrPng({
            bankBin: bankCode,
            accountNo: accountNumber,
            amount,
            transferContent,
          })
        ).toString('base64')}`
      : qr.toString();
    return {
      id,
      transferCode,
      ...(transferContent ? { transferContent } : {}),
      amount,
      status,
      qrUrl,
      recipient: { bankName, accountNumber, accountName },
      statusToken: this.statusToken(id, secret),
    };
  }
}
