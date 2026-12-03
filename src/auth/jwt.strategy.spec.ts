import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtStrategy } from './jwt.strategy';

describe('Passport authoritative current account', () => {
  const user = {
    id: '11111111-1111-4111-8111-111111111111',
    full_name: 'Current',
    email: 'current@example.test',
    phone: null,
    role: 'STAFF',
  };
  const prisma = { users: { findUnique: jest.fn() } };
  let strategy: JwtStrategy;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.users.findUnique.mockResolvedValue(user);
    strategy = Reflect.construct(JwtStrategy, [
      new ConfigService({ JWT_SECRET: 'synthetic-passport-test-secret' }),
      prisma,
    ]);
  });

  it.each(['SHIPPER', 'ADMIN'])(
    'ignores stale %s token privileges and identity fields',
    async (role) => {
      await expect(
        strategy.validate({ sub: user.id, email: 'old@example.test', role }),
      ).resolves.toEqual(user);
      expect(prisma.users.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: user.id } }),
      );
    },
  );

  it.each([null, { ...user, role: 'MANAGER' }])(
    'rejects deleted or invalid accounts',
    async (account) => {
      prisma.users.findUnique.mockResolvedValue(account);
      await expect(
        strategy.validate({ sub: user.id, email: user.email, role: 'ADMIN' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    },
  );

  it('normalizes a legacy delivery DB role to STAFF', async () => {
    prisma.users.findUnique.mockResolvedValue({ ...user, role: 'SHIPPER' });
    await expect(
      strategy.validate({ sub: user.id, email: user.email, role: 'SHIPPER' }),
    ).resolves.toEqual(user);
  });

  it('fails closed if JWT_SECRET is missing rather than accepting a known fallback key', () => {
    const previous = process.env.JWT_SECRET;
    delete process.env.JWT_SECRET;
    try {
      expect(() =>
        Reflect.construct(JwtStrategy, [new ConfigService(), prisma]),
      ).toThrow();
    } finally {
      if (previous === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = previous;
    }
  });
});
