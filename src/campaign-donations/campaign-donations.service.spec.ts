import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { createHash, randomUUID } from 'node:crypto';
import type { PrismaService } from '../prisma/prisma.service';
import { CampaignDonationLedgerSearchDto } from './campaign-donations.dto';
import { CampaignDonationsService } from './campaign-donations.service';

const confirmedAt = new Date('2027-01-02T10:00:00Z');
const actor = '20000000-0000-4000-8000-000000000001';
const bankDetails = {
  CAMPAIGN_2027_DONATIONS_ENABLED: 'true',
  CAMPAIGN_2027_VIETQR_BANK_CODE: '123456',
  CAMPAIGN_2027_VIETQR_BANK_NAME: 'Test bank',
  CAMPAIGN_2027_VIETQR_ACCOUNT_NO: '0123456789',
  CAMPAIGN_2027_VIETQR_ACCOUNT_NAME: 'TEST RECIPIENT',
  CAMPAIGN_2027_STATUS_SECRET: 'test-only-do-not-use-'.repeat(2),
};

const donor = {
  donorType: 'student' as const,
  amount: 50_000,
  fullName: 'Test Student',
  studentId: 'S01234567',
  studentClass: 'TEST 101',
};
const studentMemo = 'S01234567_TEST101_TestStudent_UngHoXTN2027';
const createdAt = new Date('2026-12-31T18:30:00Z');

const duplicate = () =>
  new Prisma.PrismaClientKnownRequestError('Duplicate', {
    clientVersion: 'test',
    code: 'P2002',
  });

function setup(overrides: Partial<typeof bankDetails> = {}) {
  const rows = new Map<string, Record<string, unknown>>();
  const db = {
    findUnique: jest.fn(
      ({ where, select }: Prisma.CampaignDonationFindUniqueArgs) => {
        const row = where.id
          ? rows.get(where.id)
          : Array.from(rows.values()).find(
              (record) => record.idempotencyHash === where.idempotencyHash,
            );
        if (!row || (where.deletedAt === null && row.deletedAt !== null))
          return Promise.resolve(null);
        if (!select) return Promise.resolve(row);
        return Promise.resolve(
          Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])),
        );
      },
    ),
    create: jest.fn(
      ({ data }: { data: Prisma.CampaignDonationUncheckedCreateInput }) => {
        if (
          Array.from(rows.values()).some(
            (record) => record.idempotencyHash === data.idempotencyHash,
          )
        ) {
          return Promise.reject(duplicate());
        }
        const row = {
          status: 'PENDING',
          createdAt,
          confirmedAt: null,
          transferDate: null,
          bankTransactionRef: null,
          deletedAt: null,
          ...data,
          id: randomUUID(),
        };
        rows.set(row.id, row);
        return Promise.resolve(row);
      },
    ),
    updateMany: jest.fn(
      ({
        where,
        data,
      }: {
        where: { id: string; status?: string; deletedAt?: null };
        data: Prisma.CampaignDonationUncheckedUpdateManyInput;
      }) => {
        const oldRecord = rows.get(where.id);
        if (
          !oldRecord ||
          (where.status && oldRecord.status !== where.status) ||
          (where.deletedAt === null && oldRecord.deletedAt !== null)
        )
          return Promise.resolve({ count: 0 });
        if (
          typeof data.bankTransactionRef === 'string' &&
          Array.from(rows.values()).some(
            (record) => record.bankTransactionRef === data.bankTransactionRef,
          )
        ) {
          return Promise.reject(duplicate());
        }
        rows.set(where.id, { ...oldRecord, ...data });
        return Promise.resolve({ count: 1 });
      },
    ),
    count: jest.fn(({ where }: Prisma.CampaignDonationCountArgs) =>
      Promise.resolve(
        Array.from(rows.values()).filter(
          (row) => where?.deletedAt !== null || row.deletedAt === null,
        ).length,
      ),
    ),
    groupBy: jest.fn<
      Promise<
        { status: string; _count: { _all: number }; _sum: { amount: number } }[]
      >,
      [Prisma.CampaignDonationGroupByArgs]
    >(() => Promise.resolve([])),
    aggregate: jest.fn<
      Promise<{ _count: { _all: number }; _sum: { amount: number | null } }>,
      [Prisma.CampaignDonationAggregateArgs]
    >(() => Promise.resolve({ _count: { _all: 0 }, _sum: { amount: null } })),
    findMany: jest.fn(
      ({ where, select }: Prisma.CampaignDonationFindManyArgs) =>
        Promise.resolve(
          Array.from(rows.values())
            .filter(
              (row) => where?.deletedAt !== null || row.deletedAt === null,
            )
            .map((row) =>
              select
                ? Object.fromEntries(
                    Object.keys(select).map((key) => [key, row[key]]),
                  )
                : row,
            ),
        ),
    ),
  };
  const transaction = jest.fn((queries: Promise<unknown>[]) =>
    Promise.all(queries),
  );
  const queryRaw = jest.fn<
    Promise<unknown[]>,
    [TemplateStringsArray, ...unknown[]]
  >();
  const service = new CampaignDonationsService(
    {
      campaignDonation: db,
      $transaction: transaction,
      $queryRaw: queryRaw,
    } as unknown as PrismaService,
    new ConfigService({ ...bankDetails, ...overrides }),
  );
  return { db, rows, service, transaction, queryRaw };
}

const confirm = (transferCode: string, bankTransactionRef = 'REF-100') => ({
  transferCode,
  amount: donor.amount,
  bankTransactionRef,
});

describe('CampaignDonationsService', () => {
  it.each([
    { CAMPAIGN_2027_DONATIONS_ENABLED: 'false' },
    { CAMPAIGN_2027_VIETQR_ACCOUNT_NO: '' },
    { CAMPAIGN_2027_VIETQR_BANK_CODE: 'invalid' },
    { CAMPAIGN_2027_STATUS_SECRET: 'weak' },
  ])(
    'stays closed without explicit enablement and valid dedicated config',
    async (overrides) => {
      const { service, db } = setup(overrides);
      expect(service.getConfig()).toEqual({
        enabled: false,
        minAmount: 5_000,
        studentEmailSupported: true,
      });
      await expect(service.create(randomUUID(), donor)).rejects.toMatchObject({
        status: 503,
      });
      expect(db.create).not.toHaveBeenCalled();
    },
  );

  it('issues the student statement memo and renders a private QR locally', async () => {
    const { service, rows } = setup();
    const receipt = await service.create(randomUUID(), donor);
    expect(receipt).toMatchObject({
      status: 'PENDING',
      amount: donor.amount,
      transferContent: studentMemo,
      recipient: {
        bankName: 'Test bank',
        accountNumber: '0123456789',
        accountName: 'TEST RECIPIENT',
      },
    });
    expect(receipt.transferCode).toMatch(/^XTN27[A-F0-9]{16}$/);
    expect(receipt.statusToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Object.keys(receipt).sort()).toEqual([
      'amount',
      'id',
      'qrUrl',
      'recipient',
      'status',
      'statusToken',
      'transferCode',
      'transferContent',
    ]);
    expect(receipt.qrUrl).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
    expect(rows.get(receipt.id)).toMatchObject({
      studentId: donor.studentId,
      transferContent: studentMemo,
      studentEmail: null,
      requestHash: createHash('sha256')
        .update(
          JSON.stringify({
            amount: donor.amount,
            donorType: donor.donorType,
            fullName: donor.fullName,
            studentId: donor.studentId,
            studentClass: donor.studentClass,
          }),
        )
        .digest('hex'),
    });
    await expect(
      service.getStatus(receipt.id, `Bearer ${receipt.statusToken}`),
    ).resolves.toStrictEqual({
      transferCode: receipt.transferCode,
      transferContent: studentMemo,
      amount: donor.amount,
      status: 'PENDING',
    });
    await expect(
      service.getStatus(receipt.id, 'Bearer invalid'),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.getStatus(randomUUID(), `Bearer ${receipt.statusToken}`),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('keeps student email private while making it available for admin certification', async () => {
    const { service, rows } = setup();
    const key = randomUUID();
    const studentEmail = 'sv.certificate@example.test';
    const receipt = await service.create(key, {
      ...donor,
      studentEmail: '  ' + studentEmail + '  ',
    });

    expect(rows.get(receipt.id)).toMatchObject({ studentEmail });
    expect(receipt.transferContent).toBe(studentMemo);
    expect(receipt).not.toHaveProperty('studentEmail');
    await expect(
      service.getStatus(receipt.id, 'Bearer ' + receipt.statusToken),
    ).resolves.not.toHaveProperty('studentEmail');
    await expect(
      service.create(key, { ...donor, studentEmail }),
    ).resolves.toEqual(receipt);
    await expect(
      service.create(key, { ...donor, studentEmail: 'different@example.test' }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(service.create(key, donor)).rejects.toMatchObject({
      status: 409,
    });
    await expect(service.list({})).resolves.toMatchObject({
      data: [{ studentEmail }],
    });
    await expect(service.confirm(receipt.id, {}, actor)).resolves.toMatchObject(
      {
        status: 'CONFIRMED',
        studentEmail,
      },
    );
  });

  it('does not store or fingerprint email addresses supplied by guests', async () => {
    const { service, rows } = setup();
    const key = randomUUID();
    const guest = { donorType: 'guest' as const, amount: 5_000 };
    const receipt = await service.create(key, {
      ...guest,
      studentEmail: 'guest@example.test',
    });

    expect(rows.get(receipt.id)).toHaveProperty('studentEmail', null);
    expect(receipt).not.toHaveProperty('studentEmail');
    await expect(service.create(key, guest)).resolves.toEqual(receipt);
  });

  it('uses the original memo for an issued receipt from before the format change', async () => {
    const { service, rows } = setup();
    const key = randomUUID();
    const { id, transferCode } = await service.create(key, donor);
    rows.set(id, { ...rows.get(id), transferContent: null });

    const replay = await service.create(key, donor);
    const qr = new URL(replay.qrUrl);
    expect(replay).not.toHaveProperty('transferContent');
    expect(qr.hostname).toBe('img.vietqr.io');
    expect(qr.searchParams.get('addInfo')).toBe(transferCode);
    await expect(
      service.confirm(id, confirm(transferCode), actor),
    ).resolves.toMatchObject({
      status: 'CONFIRMED',
    });
  });

  it('keeps student accents and formatting in the donor record and uses ASCII in the memo', async () => {
    const { service, rows } = setup();
    const fullName = 'Đỗ Nguyễn Văn An';
    const studentClass = '27 T-1';
    const receipt = await service.create(randomUUID(), {
      ...donor,
      fullName,
      studentClass,
    });
    expect(receipt).toHaveProperty(
      'transferContent',
      'S01234567_27T1_DoNguyenVanAn_UngHoXTN2027',
    );
    expect(rows.get(receipt.id)).toMatchObject({ fullName, studentClass });
  });

  it('rejects a memo beyond the QR capacity before creating a record', async () => {
    const { service, db } = setup();
    await expect(
      service.create(randomUUID(), { ...donor, fullName: 'A'.repeat(95) }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'CAMPAIGN_2027_TRANSFER_CONTENT_INVALID' },
    });
    expect(db.create).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent retries, rejecting a key reused with changed details', async () => {
    const { service, rows } = setup();
    const key = randomUUID();
    const [first, second] = await Promise.all([
      service.create(key, donor),
      service.create(key, donor),
    ]);
    expect(second).toEqual(first);
    expect(rows.size).toBe(1);
    await expect(
      service.create(key, { ...donor, amount: 60_000 }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('validates the key and requires student details when student credit is requested', async () => {
    const { service, db, rows } = setup();
    await expect(service.create('bad-key', donor)).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      service.create(randomUUID(), {
        donorType: 'student',
        amount: donor.amount,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(db.create).not.toHaveBeenCalled();
    const guest = await service.create(randomUUID(), {
      donorType: 'guest',
      amount: 5_000,
    });
    expect(rows.get(guest.id)).toMatchObject({
      fullName: null,
      studentId: null,
      studentClass: null,
    });
    expect(guest).not.toHaveProperty('transferContent');
    expect(new URL(guest.qrUrl).searchParams.get('addInfo')).toBe(
      guest.transferCode,
    );
  });

  it('atomically records exact confirmation once, including the admin and time', async () => {
    const { service, db, rows } = setup();
    const receipt = await service.create(randomUUID(), donor);
    const input = { ...confirm(studentMemo), transferDate: '2026-12-29' };
    await expect(
      service.confirm(receipt.id, confirm(receipt.transferCode), actor),
    ).rejects.toMatchObject({
      status: 409,
    });
    db.updateMany.mockImplementationOnce(({ where, data }) => {
      rows.set(where.id, { ...rows.get(where.id), ...data, confirmedAt });
      return Promise.resolve({ count: 1 });
    });
    const confirmed = await service.confirm(receipt.id, input, actor);
    expect(confirmed).toMatchObject({
      status: 'CONFIRMED',
      bankTransactionRef: 'REF-100',
      confirmedAt,
      transferDate: '2027-01-01',
    });
    expect(confirmed).not.toHaveProperty('requestHash');
    expect(rows.get(receipt.id)?.confirmedBy).toBe(actor);
    expect(rows.get(receipt.id)?.transferDate).toBeNull();
    await expect(
      service.confirm(receipt.id, input, actor),
    ).resolves.toStrictEqual(confirmed);
    expect(db.updateMany).toHaveBeenCalledTimes(1);
    await expect(
      service.confirm(
        receipt.id,
        { ...input, bankTransactionRef: 'REF-102' },
        actor,
      ),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      service.getStatus(receipt.id, `Bearer ${receipt.statusToken}`),
    ).resolves.toMatchObject({ status: 'CONFIRMED' });
  });

  it('records a manual confirmation once without inventing a bank reference', async () => {
    const { service, rows, db } = setup();
    const receipt = await service.create(randomUUID(), {
      donorType: 'guest',
      amount: 5000,
    });
    const result = await service.confirm(receipt.id, {}, actor);
    expect(result).toMatchObject({
      status: 'CONFIRMED',
      bankTransactionRef: null,
      transferDate: '2027-01-01',
    });
    expect(rows.get(receipt.id)).toMatchObject({
      confirmedBy: actor,
      confirmedAt: expect.any(Date),
    });
    await expect(service.confirm(receipt.id, {}, actor)).resolves.toEqual(
      result,
    );
    expect(db.updateMany).toHaveBeenCalledTimes(1);
  });

  it('replays older confirmations without changing their request date or audit', async () => {
    const { service, db, rows } = setup();
    const receipt = await service.create(randomUUID(), donor);
    const before = await service.confirm(receipt.id, {}, actor);
    const otherAdmin = randomUUID();

    await expect(
      service.confirm(
        receipt.id,
        { ...confirm(studentMemo), transferDate: '2027-01-01' },
        otherAdmin,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(rows.get(receipt.id)?.transferDate).toBeNull();

    const oldStoredDate = new Date('2026-12-29T00:00:00Z');
    rows.set(receipt.id, {
      ...rows.get(receipt.id),
      transferDate: oldStoredDate,
    });
    expect(rows.get(receipt.id)?.confirmedBy).toBe(actor);
    await expect(
      service.confirm(receipt.id, { transferDate: '2026-12-30' }, otherAdmin),
    ).resolves.toEqual({ ...before, transferDate: '2027-01-01' });
    expect(rows.get(receipt.id)?.transferDate).toBe(oldStoredDate);
    expect(db.updateMany).toHaveBeenCalledTimes(1);
  });

  it('soft-deletes confirmed donations, retains their audit and blocks replay', async () => {
    const { service, rows } = setup();
    const key = randomUUID();
    const input = { donorType: 'guest' as const, amount: 50_000 };
    const receipt = await service.create(key, input);
    await service.confirm(receipt.id, confirm(receipt.transferCode), actor);
    await service.remove(receipt.id, actor);
    const deleted = rows.get(receipt.id);
    expect(deleted).toMatchObject({
      status: 'CONFIRMED',
      bankTransactionRef: 'REF-100',
      deletedAt: expect.any(Date),
      deletedBy: actor,
    });
    await service.remove(receipt.id, actor);
    expect(rows.get(receipt.id)).toEqual(deleted);
    await expect(service.list({})).resolves.toMatchObject({
      data: [],
      meta: { total: 0 },
    });
    await expect(
      service.getStatus(receipt.id, `Bearer ${receipt.statusToken}`),
    ).rejects.toMatchObject({ status: 404 });
    await expect(service.confirm(receipt.id, {}, actor)).rejects.toMatchObject({
      status: 404,
    });
    await expect(service.create(key, input)).rejects.toMatchObject({
      status: 409,
      response: { code: 'CAMPAIGN_2027_DONATION_REMOVED' },
    });
    const next = await service.create(randomUUID(), input);
    await expect(
      service.confirm(next.id, confirm(next.transferCode), actor),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('rejects incorrect evidence and prevents the same bank transaction confirming two receipts', async () => {
    const { service, db } = setup();
    const a = await service.create(randomUUID(), donor);
    const b = await service.create(randomUUID(), donor);
    await expect(
      service.confirm(a.id, { ...confirm(studentMemo), amount: 51_000 }, actor),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      service.confirm(a.id, confirm(b.transferCode), actor),
    ).rejects.toMatchObject({ status: 409 });
    expect(db.updateMany).not.toHaveBeenCalled();
    await service.confirm(a.id, confirm(studentMemo, 'ref-100'), actor);
    await expect(
      service.confirm(b.id, confirm(studentMemo, 'REF-100'), actor),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      service.getStatus(b.id, `Bearer ${b.statusToken}`),
    ).resolves.toMatchObject({ status: 'PENDING' });
  });

  it('keeps campaign totals independent of the filtered page and excludes deleted donations', async () => {
    const { service, db, transaction } = setup();
    db.groupBy.mockResolvedValueOnce([
      { status: 'PENDING', _count: { _all: 8 }, _sum: { amount: 410_000 } },
      { status: 'CONFIRMED', _count: { _all: 19 }, _sum: { amount: 920_000 } },
    ]);
    const result = await service.list({
      status: 'PENDING',
      search: 'Nobody',
      page: 2,
      limit: 20,
    });
    expect(result).toEqual({
      data: [],
      meta: { page: 2, limit: 20, total: 0, pages: 0 },
      summary: {
        totalCount: 27,
        confirmedCount: 19,
        confirmedAmount: 920_000,
        pendingCount: 8,
        pendingAmount: 410_000,
      },
    });
    expect(db.groupBy).toHaveBeenCalledWith({
      by: ['status'],
      where: { deletedAt: null },
      _count: { _all: true },
      _sum: { amount: true },
    });
    expect(transaction).toHaveBeenCalledWith(expect.any(Array), {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
  });

  it('returns zero totals for an empty campaign', async () => {
    const { service } = setup();
    await expect(service.list({})).resolves.toMatchObject({
      summary: {
        totalCount: 0,
        confirmedCount: 0,
        confirmedAmount: 0,
        pendingCount: 0,
        pendingAmount: 0,
      },
    });
  });

  it('lists only selected campaign records and omits security material', async () => {
    const { service, db } = setup();
    await service.create(randomUUID(), donor);
    const result = await service.list({
      status: 'PENDING',
      page: 2,
      limit: 1,
      search: 'S0123',
    });
    expect(result.meta).toEqual({ page: 2, limit: 1, total: 1, pages: 1 });
    expect(result.data[0]).not.toHaveProperty('idempotencyHash');
    expect(result.data[0]).not.toHaveProperty('requestHash');
    expect(result.data[0].transferDate).toBe('2027-01-01');
    const [request] = db.findMany.mock.calls[0];
    expect(request.where?.status).toBe('PENDING');
    expect(request.where?.OR).toContainEqual({
      studentId: { contains: 'S0123', mode: 'insensitive' },
    });
    expect(request.where?.OR).toContainEqual({
      transferContent: { contains: 'S0123', mode: 'insensitive' },
    });
    expect(request.skip).toBe(1);
    expect(request.take).toBe(1);
  });

  it('searches for names with accents or by the unaccented student memo', async () => {
    const { service, db } = setup();
    await service.list({ search: '  Đỗ Nguyễn Văn An  ' });
    const [request] = db.findMany.mock.calls[0];
    expect(request.where?.OR).toEqual(
      expect.arrayContaining([
        { fullName: { contains: 'Đỗ Nguyễn Văn An', mode: 'insensitive' } },
        { transferContent: { contains: 'DoNguyenVanAn', mode: 'insensitive' } },
      ]),
    );
  });

  it('returns the transfer date and masked name without private ledger fields', async () => {
    const { service, db, transaction } = setup({
      CAMPAIGN_2027_DONATIONS_ENABLED: 'false',
    });
    db.findMany.mockResolvedValueOnce([
      {
        id: 'internal-donation-id',
        amount: 50_000,
        confirmedAt: new Date('2027-01-01T18:07:00Z'),
        createdAt,
        transferDate: new Date('2026-12-29T00:00:00Z'),
        transferCode: 'PRIVATE',
        fullName: 'Private Student',
        studentId: 'PRIVATE',
        studentEmail: 'private@example.test',
        bankTransactionRef: 'PRIVATE',
      },
    ]);
    db.aggregate.mockResolvedValueOnce({
      _count: { _all: 3 },
      _sum: { amount: 130_000 },
    });

    await expect(service.getLedger({ page: 2, limit: 1 })).resolves.toEqual({
      data: [
        {
          confirmedDate: '2027-01-02',
          transferDate: '2027-01-01',
          donorDisplayName: '*** Student',
          amount: 50_000,
        },
      ],
      meta: { page: 2, limit: 1, total: 3, pages: 3, totalAmount: 130_000 },
    });
    const where = {
      status: 'CONFIRMED',
      confirmedAt: { not: null },
      deletedAt: null,
    };
    expect(db.findMany).toHaveBeenCalledWith({
      where,
      skip: 1,
      take: 1,
      orderBy: [{ confirmedAt: 'desc' }, { id: 'desc' }],
      select: {
        confirmedAt: true,
        createdAt: true,
        amount: true,
        fullName: true,
      },
    });
    expect(db.aggregate).toHaveBeenCalledWith({
      where,
      _count: { _all: true },
      _sum: { amount: true },
    });
    expect(transaction).toHaveBeenCalledWith(expect.any(Array), {
      isolationLevel: 'RepeatableRead',
    });
  });

  it.each([
    {
      search: '  ĐỖ Nguyễn Thị Lan  ',
      expected: 'đỗ nguyễn thị lan',
      studentMatch: false,
    },
    { search: '  it_123456  ', expected: 'it_123456', studentMatch: true },
    { search: 'Lan', expected: 'lan', studentMatch: true },
    {
      search: "Nguyễn, Văn D'An",
      expected: "nguyễn, văn d'an",
      studentMatch: false,
    },
  ])(
    'parameterizes $search and keeps public lookup rows masked',
    async ({ search, expected, studentMatch }) => {
      const { service, queryRaw } = setup();
      queryRaw
        .mockResolvedValueOnce([
          {
            confirmedAt: new Date('2027-01-02T10:00:00Z'),
            createdAt,
            transferDate: new Date('2026-12-29T00:00:00Z'),
            amount: 5_000,
            fullName: 'Nguyễn Thị Lan',
            studentEmail: 'private@example.test',
          },
        ])
        .mockResolvedValueOnce([{ total: 5n, totalAmount: 25_000n }]);

      await expect(
        service.searchLedger({ search, page: 2, limit: 3 }),
      ).resolves.toEqual({
        data: [
          {
            confirmedAt: '2027-01-02T10:00:00.000Z',
            confirmedDate: '2027-01-02',
            transferDate: '2027-01-01',
            amount: 5_000,
            donorDisplayName: '*** Lan',
          },
        ],
        meta: { page: 2, limit: 3, total: 5, pages: 2, totalAmount: 25_000 },
      });
      const [rowsQuery, totalsQuery] = queryRaw.mock.calls.map(
        ([strings, ...values]) => Prisma.sql(strings, ...values),
      );
      expect(rowsQuery.sql).toContain('created_at AS "createdAt"');
      const parameters = studentMatch
        ? [expected.normalize('NFD'), expected]
        : [expected.normalize('NFD')];
      expect(rowsQuery.values).toEqual([...parameters, 3, 3]);
      expect(totalsQuery.values).toEqual(parameters);
      for (const query of [rowsQuery, totalsQuery]) {
        expect(query.sql).toContain(
          "status = 'CONFIRMED' AND deleted_at IS NULL",
        );
        expect(query.sql.includes('lower(student_id)')).toBe(studentMatch);
        expect(query.sql).not.toContain(expected);
      }
    },
  );

  it('uses the request date for older donations and keeps single-token names private', async () => {
    const { service, db, queryRaw } = setup();
    const row = {
      confirmedAt,
      createdAt,
      amount: 5_000,
      fullName: 'Lan',
      transferDate: null,
    };
    db.findMany.mockResolvedValueOnce([row]);
    queryRaw
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([{ total: 1n, totalAmount: 5_000n }]);
    const expected = {
      data: [{ transferDate: '2027-01-01', donorDisplayName: null }],
    };
    await expect(service.getLedger({})).resolves.toMatchObject(expected);
    await expect(
      service.searchLedger({ search: 'Lan' }),
    ).resolves.toMatchObject(expected);
  });

  it('returns an empty public ledger search without falling back to all rows', async () => {
    const { service, queryRaw } = setup();
    queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ total: 0n, totalAmount: 0n }]);
    await expect(
      service.searchLedger({ search: '231234567' }),
    ).resolves.toEqual({
      data: [],
      meta: { page: 1, limit: 10, total: 0, pages: 0, totalAmount: 0 },
    });
  });

  it('uses the default public ledger page when pagination fields are null', async () => {
    const { service, queryRaw } = setup();
    queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ total: 0n, totalAmount: 0n }]);
    const input = plainToInstance(CampaignDonationLedgerSearchDto, {
      search: 'Test Student',
      page: null,
      limit: null,
    });

    await expect(service.searchLedger(input)).resolves.toEqual({
      data: [],
      meta: { page: 1, limit: 10, total: 0, pages: 0, totalAmount: 0 },
    });
    const [strings, ...values] = queryRaw.mock.calls[0];
    expect(Prisma.sql(strings, ...values).values.slice(-2)).toEqual([10, 0]);
  });

  it('returns an empty ledger with zero totals when nothing was confirmed', async () => {
    const { service } = setup();
    await expect(service.getLedger({})).resolves.toEqual({
      data: [],
      meta: { page: 1, limit: 10, total: 0, pages: 0, totalAmount: 0 },
    });
  });
});
