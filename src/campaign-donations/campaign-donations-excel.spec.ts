import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import writeExcelFile from 'write-excel-file/universal-single-thread';
import type { PrismaService } from '../prisma/prisma.service';
import { CampaignDonationsService } from './campaign-donations.service';

jest.mock('write-excel-file/universal-single-thread', () => {
  const writer = jest.requireActual<
    typeof import('write-excel-file/universal-single-thread')
  >('write-excel-file/universal-single-thread');
  return jest.fn(writer.default);
});

const student = {
  transferCode: 'XTN27TEST',
  transferContent: '001234_23T_DT3_NguyenVanAn_UngHoXTN2027',
  fullName: '=1+1',
  studentId: '001234',
  studentEmail: 'student@example.test',
  studentClass: '23T_DT3',
  amount: 50000,
  donorType: 'student',
  status: 'CONFIRMED',
  createdAt: new Date('2026-12-31T18:30:00Z'),
  confirmedAt: new Date('2027-01-02T01:00:00Z'),
  bankTransactionRef: '00001',
};

const guest = {
  ...student,
  transferCode: 'XTN27GUEST',
  transferContent: null,
  fullName: null,
  donorType: 'guest',
  status: 'PENDING',
  confirmedAt: null,
  bankTransactionRef: null,
};

describe('campaign donation workbook', () => {
  it('exports numeric 2027 PVCĐ points per confirmed student donation only', async () => {
    const tiers = [
      [19_999, 0],
      [20_000, 3],
      [39_999, 3],
      [40_000, 5],
      [59_999, 5],
      [60_000, 7],
      [99_999, 7],
      [100_000, 8],
      [119_999, 8],
      [120_000, 10],
      [250_000, 10],
    ];
    const findMany = jest
      .fn()
      .mockResolvedValue([
        ...tiers.map(([amount]) => ({ ...student, amount })),
        { ...student, status: 'PENDING', confirmedAt: null },
        { ...guest, status: 'CONFIRMED', confirmedAt: student.confirmedAt },
      ]);
    const service = new CampaignDonationsService(
      { campaignDonation: { findMany } } as unknown as PrismaService,
      new ConfigService(),
    );

    await service.exportDonations({});
    const rows = jest.mocked(writeExcelFile).mock.lastCall?.[0];
    expect(rows?.[0]).toHaveProperty('6.value', 'Điểm PVCĐ quy đổi');
    tiers.forEach(([, points], index) => {
      expect(rows?.[index + 1]).toHaveProperty('6', {
        type: Number,
        value: points,
      });
    });
    expect(rows?.[tiers.length + 1]).toHaveProperty('6', null);
    expect(rows?.[tiers.length + 2]).toHaveProperty('6', null);
  });

  it.each(['PENDING', 'CONFIRMED', undefined] as const)(
    'exports all active rows in scope %s as XLSX',
    async (status) => {
      const findMany = jest
        .fn<Promise<object[]>, [Prisma.CampaignDonationFindManyArgs]>()
        .mockResolvedValue(
          status === 'PENDING' ? [] : status ? [student] : [student, guest],
        );
      const service = new CampaignDonationsService(
        { campaignDonation: { findMany } } as unknown as PrismaService,
        new ConfigService(),
      );
      const file = await service.exportDonations({ status });
      const [query] = findMany.mock.calls[0];
      expect(query.where).toEqual({ deletedAt: null, status });
      expect(query.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
      expect(query).not.toHaveProperty('skip');
      expect(query).not.toHaveProperty('take');
      expect(query.select?.studentEmail).toBe(true);
      expect(query.select).not.toHaveProperty('requestHash');
      expect(query.select).not.toHaveProperty('accountNumber');
      expect(file.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 3, 4]));
      const rows = jest.mocked(writeExcelFile).mock.lastCall?.[0];
      if (status === 'PENDING') {
        expect(rows).toHaveLength(1);
      } else {
        expect(rows?.[1]).toEqual(
          expect.arrayContaining([
            { type: String, value: '=1+1' },
            { type: String, value: '001234' },
            { type: String, value: 'student@example.test' },
            { type: Number, value: 50000, format: '#,##0' },
            { type: Date, value: new Date('2027-01-01'), format: 'dd/mm/yyyy' },
          ]),
        );
      }
      if (!status) {
        expect(rows?.[2]).toEqual(
          expect.arrayContaining([
            { type: String, value: 'Khách ẩn danh' },
            { type: String, value: 'Chưa xác nhận' },
            { type: String, value: 'XTN27GUEST' },
          ]),
        );
        expect(rows?.[2]).not.toContainEqual({
          type: String,
          value: student.studentEmail,
        });
      }
    },
  );
});
