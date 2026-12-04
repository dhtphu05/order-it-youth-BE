import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../prisma/prisma.service';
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
        if (!row || !select) return Promise.resolve(row ?? null);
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
          confirmedAt: null,
          bankTransactionRef: null,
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
        where: { id: string; status: string };
        data: Prisma.CampaignDonationUncheckedUpdateManyInput;
      }) => {
        const oldRecord = rows.get(where.id);
        if (!oldRecord || oldRecord.status !== where.status)
          return Promise.resolve({ count: 0 });
        if (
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
    count: jest.fn(() => Promise.resolve(rows.size)),
    aggregate: jest.fn<
      Promise<{ _count: { _all: number }; _sum: { amount: number | null } }>,
      [Prisma.CampaignDonationAggregateArgs]
    >(() => Promise.resolve({ _count: { _all: 0 }, _sum: { amount: null } })),
    findMany: jest.fn(({ select }: Prisma.CampaignDonationFindManyArgs) =>
      Promise.resolve(
        Array.from(rows.values(), (row) =>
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
  const service = new CampaignDonationsService(
    {
      campaignDonation: db,
      $transaction: transaction,
    } as unknown as PrismaService,
    new ConfigService({ ...bankDetails, ...overrides }),
  );
  return { db, rows, service, transaction };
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
      expect(service.getConfig()).toEqual({ enabled: false, minAmount: 5_000 });
      await expect(service.create(randomUUID(), donor)).rejects.toMatchObject({
        status: 503,
      });
      expect(db.create).not.toHaveBeenCalled();
    },
  );

  it('issues a private pending receipt and a memo without student information', async () => {
    const { service, rows } = setup();
    const receipt = await service.create(randomUUID(), donor);
    expect(receipt).toMatchObject({
      status: 'PENDING',
      amount: donor.amount,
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
    ]);
    const qr = new URL(receipt.qrUrl);
    expect(qr.hostname).toBe('img.vietqr.io');
    expect(qr.searchParams.get('addInfo')).toBe(receipt.transferCode);
    expect(qr.searchParams.get('amount')).toBe(String(donor.amount));
    expect(rows.get(receipt.id)?.studentId).toBe(donor.studentId);
    await expect(
      service.getStatus(receipt.id, `Bearer ${receipt.statusToken}`),
    ).resolves.toStrictEqual({
      transferCode: receipt.transferCode,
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
  });

  it('atomically records exact confirmation once, including the admin and time', async () => {
    const { service, db, rows } = setup();
    const receipt = await service.create(randomUUID(), donor);
    const input = confirm(receipt.transferCode);
    db.updateMany.mockImplementationOnce(({ where, data }) => {
      rows.set(where.id, { ...rows.get(where.id), ...data, confirmedAt });
      return Promise.resolve({ count: 1 });
    });
    const confirmed = await service.confirm(receipt.id, input, actor);
    expect(confirmed).toMatchObject({
      status: 'CONFIRMED',
      bankTransactionRef: 'REF-100',
      confirmedAt,
    });
    expect(confirmed).not.toHaveProperty('requestHash');
    expect(rows.get(receipt.id)?.confirmedBy).toBe(actor);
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

  it('rejects incorrect evidence and prevents the same bank transaction confirming two receipts', async () => {
    const { service, db } = setup();
    const a = await service.create(randomUUID(), donor);
    const b = await service.create(randomUUID(), donor);
    await expect(
      service.confirm(
        a.id,
        { ...confirm(a.transferCode), amount: 51_000 },
        actor,
      ),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      service.confirm(a.id, confirm(b.transferCode), actor),
    ).rejects.toMatchObject({ status: 409 });
    expect(db.updateMany).not.toHaveBeenCalled();
    await service.confirm(a.id, confirm(a.transferCode, 'ref-100'), actor);
    await expect(
      service.confirm(b.id, confirm(b.transferCode, 'REF-100'), actor),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      service.getStatus(b.id, `Bearer ${b.statusToken}`),
    ).resolves.toMatchObject({ status: 'PENDING' });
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
    const [request] = db.findMany.mock.calls[0];
    expect(request.where?.status).toBe('PENDING');
    expect(request.where?.OR).toContainEqual({
      studentId: { contains: 'S0123', mode: 'insensitive' },
    });
    expect(request.skip).toBe(1);
    expect(request.take).toBe(1);
  });

  it('returns only a Vietnam-local date and amount for confirmed ledger rows', async () => {
    const { service, db, transaction } = setup({
      CAMPAIGN_2027_DONATIONS_ENABLED: 'false',
    });
    db.findMany.mockResolvedValueOnce([
      {
        id: 'internal-donation-id',
        amount: 50_000,
        confirmedAt: new Date('2027-01-01T18:07:00Z'),
        transferCode: 'PRIVATE',
        fullName: 'Private Student',
        studentId: 'PRIVATE',
        bankTransactionRef: 'PRIVATE',
      },
    ]);
    db.aggregate.mockResolvedValueOnce({
      _count: { _all: 3 },
      _sum: { amount: 130_000 },
    });

    await expect(service.getLedger({ page: 2, limit: 1 })).resolves.toEqual({
      data: [{ confirmedDate: '2027-01-02', amount: 50_000 }],
      meta: { page: 2, limit: 1, total: 3, pages: 3, totalAmount: 130_000 },
    });
    const where = { status: 'CONFIRMED', confirmedAt: { not: null } };
    expect(db.findMany).toHaveBeenCalledWith({
      where,
      skip: 1,
      take: 1,
      orderBy: [{ confirmedAt: 'desc' }, { id: 'desc' }],
      select: { confirmedAt: true, amount: true },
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

  it('returns an empty ledger with zero totals when nothing was confirmed', async () => {
    const { service } = setup();
    await expect(service.getLedger({})).resolves.toEqual({
      data: [],
      meta: { page: 1, limit: 10, total: 0, pages: 0, totalAmount: 0 },
    });
  });
});
