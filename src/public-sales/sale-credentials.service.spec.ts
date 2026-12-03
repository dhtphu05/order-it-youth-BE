import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHmac } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { SaleCredentialsService } from './sale-credentials.service';

const memberId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const teamId = '33333333-3333-4333-8333-333333333333';
const credentialId = '44444444-4444-4444-8444-444444444444';
const testPepper = 'sale-code-test-pepper-kept-separate-from-jwt';
const member = {
  id: memberId,
  user_id: userId,
  team_id: teamId,
  user: { id: userId, full_name: 'Nguyễn Minh' },
  team: { id: teamId, name: 'Đội Một', is_active: true },
};

describe('SaleCredentialsService', () => {
  let service: SaleCredentialsService;
  let configuredPepper: string | undefined;
  const prisma = {
    team_members: { findUnique: jest.fn(), findMany: jest.fn() },
    sale_credentials: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
      updateMany: jest.fn(),
    },
    audit_logs: { create: jest.fn() },
    $transaction: jest.fn(),
  };

  beforeEach(() => {
    jest.resetAllMocks();
    configuredPepper = testPepper;
    prisma.$transaction.mockImplementation(async (work) =>
      typeof work === 'function' ? work(prisma) : Promise.all(work),
    );
    prisma.team_members.findUnique.mockResolvedValue(member);
    prisma.sale_credentials.upsert.mockResolvedValue({ id: credentialId });
    prisma.sale_credentials.updateMany.mockResolvedValue({ count: 1 });
    service = new SaleCredentialsService(
      prisma as unknown as PrismaService,
      { get: jest.fn(() => configuredPepper) } as unknown as ConfigService,
    );
  });

  it('issues a five-character code, persists only its keyed digest and keeps audit logs secret-free', async () => {
    const result = await service.rotate(memberId, userId);

    expect(result).toEqual({
      member_id: memberId,
      code: expect.stringMatching(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/),
      status: 'ACTIVE',
    });
    const digest = createHmac('sha256', testPepper)
      .update(result.code)
      .digest('hex');
    const write = prisma.sale_credentials.upsert.mock.calls[0][0];
    expect(write.where).toEqual({ team_member_id: memberId });
    expect(write.create.code_digest).toBe(digest);
    expect(write.update.code_digest).toBe(digest);
    expect(write.update.revoked_at).toBeNull();
    expect(JSON.stringify(write)).not.toContain(result.code);
    expect(JSON.stringify(prisma.audit_logs.create.mock.calls)).not.toContain(
      result.code,
    );
    expect(JSON.stringify(prisma.audit_logs.create.mock.calls)).not.toContain(
      digest,
    );
  });

  it.each([undefined, '', 'short-secret'])(
    'fails closed when the separate sale-code secret is absent or weak (%s)',
    async (pepper) => {
      configuredPepper = pepper;

      await expect(service.rotate(memberId, userId)).rejects.toMatchObject({
        status: 503,
        response: expect.objectContaining({
          error_code: 'SALE_CODE_NOT_CONFIGURED',
        }),
      });
      await expect(service.resolve('K7M9X')).rejects.toMatchObject({
        status: 503,
      });
      expect(prisma.sale_credentials.upsert).not.toHaveBeenCalled();
    },
  );

  it('retries a generated-code collision without returning a failed credential', async () => {
    prisma.sale_credentials.upsert.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique credential collision', {
        code: 'P2002',
        clientVersion: '6.19.0',
        meta: { target: ['code_digest'] },
      }),
    );

    const result = await service.rotate(memberId, userId);

    expect(result.status).toBe('ACTIVE');
    expect(prisma.sale_credentials.upsert).toHaveBeenCalledTimes(2);
    expect(prisma.audit_logs.create).toHaveBeenCalledTimes(1);
  });

  it('normalizes a valid code and derives seller and team solely from its membership', async () => {
    prisma.sale_credentials.findUnique.mockResolvedValue({
      id: credentialId,
      code_digest: 'resolved-keyed-digest',
      team_member_id: memberId,
      revoked_at: null,
      member,
    });

    await expect(service.resolve(' k7m9x ')).resolves.toEqual({
      credentialId,
      credentialDigest: 'resolved-keyed-digest',
      memberId,
      sellerUserId: userId,
      sellerName: 'Nguyễn Minh',
      teamId,
      teamName: 'Đội Một',
    });
    expect(prisma.sale_credentials.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          code_digest: createHmac('sha256', testPepper)
            .update('K7M9X')
            .digest('hex'),
        },
      }),
    );
  });

  it.each([
    ['unknown', null],
    ['revoked', { id: credentialId, revoked_at: new Date(), member }],
    [
      'inactive team',
      {
        id: credentialId,
        revoked_at: null,
        member: { ...member, team: { ...member.team, is_active: false } },
      },
    ],
  ])('rejects %s codes using the same public error', async (_, credential) => {
    prisma.sale_credentials.findUnique.mockResolvedValue(credential);

    await expect(service.resolve('K7M9X')).rejects.toMatchObject({
      status: 403,
      response: expect.objectContaining({ error_code: 'SALE_CODE_INVALID' }),
    });
  });

  it.each(['K7M9', 'K7M9XX', 'K7M0X', '<bad>'])(
    'rejects malformed code %s',
    async (code) => {
      await expect(service.resolve(code)).rejects.toMatchObject({
        status: 403,
      });
      expect(prisma.sale_credentials.findUnique).not.toHaveBeenCalled();
    },
  );

  it('rejects issuing a code to a missing member or inactive team', async () => {
    prisma.team_members.findUnique.mockResolvedValueOnce(null);
    await expect(service.rotate(memberId, userId)).rejects.toMatchObject({
      status: 404,
      response: expect.objectContaining({
        error_code: 'TEAM_MEMBER_NOT_FOUND',
      }),
    });
    prisma.team_members.findUnique.mockResolvedValueOnce({
      ...member,
      team: { ...member.team, is_active: false },
    });
    await expect(service.rotate(memberId, userId)).rejects.toMatchObject({
      status: 400,
      response: expect.objectContaining({ error_code: 'TEAM_INACTIVE' }),
    });
    expect(prisma.sale_credentials.upsert).not.toHaveBeenCalled();
  });

  it('revokes a membership credential without needing the sale-code secret', async () => {
    configuredPepper = undefined;

    await expect(service.revoke(memberId, userId)).resolves.toEqual({
      member_id: memberId,
      status: 'REVOKED',
    });
    expect(prisma.sale_credentials.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ team_member_id: memberId }),
        data: { revoked_at: expect.any(Date) },
      }),
    );
  });

  it('lists memberships with status but never exposes stored digests', async () => {
    const updatedAt = new Date('2026-12-03T00:00:00Z');
    prisma.team_members.findMany.mockResolvedValue([
      { ...member, sale_credential: null },
      {
        ...member,
        id: '55555555-5555-4555-8555-555555555555',
        sale_credential: {
          code_digest: 'private-digest',
          revoked_at: null,
          updated_at: updatedAt,
        },
      },
      {
        ...member,
        id: '66666666-6666-4666-8666-666666666666',
        sale_credential: {
          code_digest: 'another-private-digest',
          revoked_at: updatedAt,
          updated_at: updatedAt,
        },
      },
    ]);

    const result = await service.list();

    expect(result.total).toBe(3);
    expect(result.data.map((row) => row.status)).toEqual([
      'NOT_ISSUED',
      'ACTIVE',
      'REVOKED',
    ]);
    expect(result.data[0]).toMatchObject({
      member_id: memberId,
      user_id: userId,
      seller_name: 'Nguyễn Minh',
      team_id: teamId,
      team_name: 'Đội Một',
      team_active: true,
      updated_at: null,
    });
    expect(JSON.stringify(result)).not.toContain('digest');
  });
});
