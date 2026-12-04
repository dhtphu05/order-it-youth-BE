import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PaymentProviderFactory } from '../payments/payment-provider.factory';
import { CreateDonationDto } from './dto/create-donation.dto';
import { DonationPaymentStatus, DonationPaymentProvider, Prisma } from '@prisma/client';
import { calculatePvcdPoints } from './donations.domain';
import { generateCertificate } from '../common/utils/certificate.util';
import { AdminDonationQueryDto } from './dto/admin-donation-query.dto';

const isCalendarDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
const donationDate = (value: string) =>
  new Date(isCalendarDay(value) ? `${value}T00:00:00+07:00` : value);

@Injectable()
export class DonationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly paymentFactory: PaymentProviderFactory,
  ) { }

  async getCertificate(id: string): Promise<Buffer> {
    const donation = await this.prisma.donations.findUnique({
      where: { id },
    });

    if (!donation) {
      throw new NotFoundException('Donation not found');
    }

    if (donation.payment_status !== DonationPaymentStatus.CONFIRMED) {
      throw new BadRequestException('Donation payment is not confirmed yet');
    }

    return generateCertificate(donation.student_name);
  }

  async create(dto: CreateDonationDto) {
    try {
      const providerEnum = dto.provider ?? DonationPaymentProvider.VIETQR;

      // Generate donation code (unique)
      // Format: {3_random_digits}-{phone_or_random_10_digits}
      const randomPrefix = Math.floor(100 + Math.random() * 900); // 100-999
      const suffix =
        dto.phone ||
        Math.floor(1000000000 + Math.random() * 9000000000).toString();
      const donationCode = `${randomPrefix}-${suffix}`;

      // Create PENDING donation
      const donation = await this.prisma.donations.create({
        data: {
          donation_code: donationCode,
          student_name: dto.student_name,
          student_class: dto.student_class,
          mssv: dto.mssv,
          phone: dto.phone,
          amount: dto.amount,
          payment_provider: providerEnum,
          payment_status: DonationPaymentStatus.PENDING,
        },
      });

      // Call Provider
      const provider = this.paymentFactory.getProvider(providerEnum);
      const paymentResult = await provider.createPayment({
        donationCode: donation.donation_code,
        amount: donation.amount,
        description: `Donation ${donation.donation_code}`,
        buyerName: donation.student_name,
        buyerPhone: donation.phone ?? undefined,
      });

      // Update donation with payment ref if available
      if (paymentResult.payment_ref || paymentResult.provider_payload) {
        await this.prisma.donations.update({
          where: { id: donation.id },
          data: {
            payment_ref: paymentResult.payment_ref,
            payment_payload: paymentResult.provider_payload ?? undefined,
          },
        });
      }

      return {
        donation_id: donation.id,
        donation_code: donation.donation_code,
        payment_provider: donation.payment_provider,
        vietqr_data: paymentResult.qr_data, // Only if VIETQR
        checkout_url: paymentResult.checkout_url, // Future use
      };
    } catch (error) {
      console.error(error);
      throw new BadRequestException(error.message);
    }
  }

  async confirm(id: string) {
    const donation = await this.prisma.donations.findUnique({
      where: { id },
    });

    if (!donation) {
      throw new NotFoundException('Donation not found');
    }

    if (donation.payment_status === DonationPaymentStatus.CONFIRMED) {
      return donation; // Idempotent
    }

    const points = calculatePvcdPoints(donation.amount);

    return this.prisma.donations.update({
      where: { id },
      data: {
        payment_status: DonationPaymentStatus.CONFIRMED,
        confirmed_at: new Date(),
        pvcd_points: points,
      },
    });
  }

  async findAll(query: AdminDonationQueryDto) {
    const {
      mssv,
      provider,
      status,
      startDate,
      endDate,
      page = 1,
      limit = 20,
    } = query;
    const skip = (page - 1) * limit;

    const where: Prisma.donationsWhereInput = {};
    if (mssv) where.mssv = { contains: mssv, mode: 'insensitive' };
    if (provider) where.payment_provider = provider;
    if (status) where.payment_status = status;

    if (startDate || endDate) {
      const start = startDate ? donationDate(startDate) : undefined;
      const end = endDate ? donationDate(endDate) : undefined;
      const wholeDay = endDate !== undefined && isCalendarDay(endDate);
      const exclusiveEnd = wholeDay && end
        ? new Date(end.getTime() + 86_400_000)
        : undefined;
      if (
        (start && !Number.isFinite(start.getTime())) ||
        (end && !Number.isFinite(end.getTime())) ||
        (start && exclusiveEnd && start >= exclusiveEnd) ||
        (start && end && !wholeDay && start > end)
      ) {
        throw new BadRequestException('Khoảng ngày ủng hộ không hợp lệ.');
      }
      where.created_at = {
        gte: start,
        lte: wholeDay ? undefined : end,
        lt: exclusiveEnd,
      };
    }

    const [data, total] = await Promise.all([
      this.prisma.donations.findMany({
        where,
        skip,
        take: Number(limit),
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.donations.count({ where }),
    ]);

    return {
      data,
      meta: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    };
  }

  async findAllPublic(query: {
    mssv?: string;
    page?: number;
    limit?: number;
    has_class?: string;
  }) {
    const { mssv, page = 1, limit = 20, has_class } = query;
    const skip = (page - 1) * limit;

    const where: any = {
      payment_status: DonationPaymentStatus.CONFIRMED, // Only show confirmed
    };
    if (mssv) where.mssv = { contains: mssv, mode: 'insensitive' };
    if (has_class === 'true') {
      where.student_class = {
        not: null,
      };
    }

    const [data, total] = await Promise.all([
      this.prisma.donations.findMany({
        where,
        skip,
        take: Number(limit),
        orderBy: { confirmed_at: 'desc' },
        select: {
          id: true,
          donation_code: true,
          student_name: true,
          student_class: true,
          mssv: true,
          amount: true,
          pvcd_points: true,
          confirmed_at: true,
          created_at: true,
          // Exclude phone and internal payment details
        },
      }),
      this.prisma.donations.count({ where }),
    ]);

    return {
      data,
      meta: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    };
  }

  async delete(id: string) {
    try {
      return await this.prisma.donations.delete({
        where: { id },
      });
    } catch (error) {
      // Check for Prisma "Record to delete does not exist" error (P2025)
      if (error.code === 'P2025') {
        throw new NotFoundException('Donation not found');
      }
      throw error;
    }
  }
}
