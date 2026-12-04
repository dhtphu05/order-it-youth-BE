import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { JwtAuthGuard } from './jwt-auth.guard';
import { PrismaService } from '../../prisma/prisma.service';

const TEST_JWT_SECRET = 'synthetic-auth-guard-test-secret';
const subject = '11111111-1111-4111-8111-111111111111';
const account = {
  id: subject,
  full_name: 'Nhân viên hiện tại',
  email: 'current@example.test',
  phone: '0901234567',
  role: 'STAFF',
};

function token(payload: unknown, key = TEST_JWT_SECRET, alg = 'HS256') {
  const header = Buffer.from(JSON.stringify({ alg })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', key)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `Bearer ${header}.${body}.${signature}`;
}

function context(authorization?: unknown) {
  const request: { headers: Record<string, unknown>; user?: unknown } = {
    headers: authorization === undefined ? {} : { authorization },
  };
  return {
    request,
    context: {
      switchToHttp: () => ({ getRequest: () => request }),
    } as ExecutionContext,
  };
}

describe('authoritative JWT account authentication', () => {
  const prisma = { users: { findUnique: jest.fn() } };
  let guard: JwtAuthGuard;

  beforeAll(() => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      JWT_SECRET: TEST_JWT_SECRET,
    });
  });
  afterAll(() => jest.restoreAllMocks());
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.users.findUnique.mockResolvedValue(account);
    guard = Reflect.construct(JwtAuthGuard, [
      prisma as unknown as PrismaService,
    ]);
  });

  it.each(['SHIPPER', 'ADMIN', 'STAFF'])(
    'uses current STAFF account instead of stale %s claims or injected roles',
    async (role) => {
      const current = context(
        token({
          sub: subject,
          role,
          roles: ['ADMIN'],
          email: 'old@example.test',
          full_name: 'Forged',
          exp: Math.floor(Date.now() / 1000) + 60,
        }),
      );
      await expect(guard.canActivate(current.context)).resolves.toBe(true);
      expect(current.request.user).toEqual(account);
      expect(prisma.users.findUnique).toHaveBeenCalledWith({
        where: { id: subject },
        select: {
          id: true,
          full_name: true,
          email: true,
          phone: true,
          role: true,
        },
      });
    },
  );

  it('rechecks the account on every request so demotion takes effect immediately', async () => {
    const current = context(token({ sub: subject, role: 'ADMIN' }));
    prisma.users.findUnique.mockResolvedValueOnce({
      ...account,
      role: 'ADMIN',
    });
    await guard.canActivate(current.context);
    expect(current.request.user).toEqual({ ...account, role: 'ADMIN' });
    await guard.canActivate(current.context);
    expect(current.request.user).toEqual(account);
    expect(prisma.users.findUnique).toHaveBeenCalledTimes(2);
  });

  it.each([null, { ...account, role: 'MANAGER' }, { ...account, role: null }])(
    'rejects a missing account or an unknown account role',
    async (user) => {
      prisma.users.findUnique.mockResolvedValue(user);
      const current = context(token({ sub: subject, role: 'ADMIN' }));
      await expect(guard.canActivate(current.context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(current.request.user).toBeUndefined();
    },
  );

  it('normalizes a legacy DB delivery account without granting management permissions', async () => {
    prisma.users.findUnique.mockResolvedValue({ ...account, role: 'SHIPPER' });
    const current = context(token({ sub: subject, role: 'ADMIN' }));
    await guard.canActivate(current.context);
    expect(current.request.user).toEqual(account);
  });

  it.each([
    undefined,
    '',
    'Basic invalid',
    ['Bearer token'],
    'Bearer malformed',
    token({ sub: subject }, 'wrong-secret'),
    token({ sub: subject }, TEST_JWT_SECRET, 'none'),
    token({ sub: subject, exp: 0 }),
    token({ sub: subject, exp: Math.floor(Date.now() / 1000) - 10 }),
    token({ sub: subject, exp: 'forever' }),
    token({ role: 'ADMIN' }),
    token({ sub: {}, role: 'ADMIN' }),
    token({ sub: 'not-a-uuid', role: 'ADMIN' }),
    token({ sub: subject, nbf: Math.floor(Date.now() / 1000) + 300 }),
    token({ sub: subject, nbf: 'invalid' }),
    token(null),
    token([]),
  ])(
    'rejects invalid authentication before any DB lookup (%p)',
    async (authorization) => {
      const current = context(authorization);
      await expect(guard.canActivate(current.context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(prisma.users.findUnique).not.toHaveBeenCalled();
      expect(current.request.user).toBeUndefined();
    },
  );

  it('supports valid legacy id subjects but replaces every privilege claim', async () => {
    const current = context(token({ id: subject, roles: ['ADMIN'] }));
    await guard.canActivate(current.context);
    expect(current.request.user).toEqual(account);
  });

  it('fails closed when the signing secret is not configured', async () => {
    const previous = process.env.JWT_SECRET;
    delete process.env.JWT_SECRET;
    try {
      await expect(
        guard.canActivate(context(token({ sub: subject })).context),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(prisma.users.findUnique).not.toHaveBeenCalled();
    } finally {
      process.env.JWT_SECRET = previous;
    }
  });
});
