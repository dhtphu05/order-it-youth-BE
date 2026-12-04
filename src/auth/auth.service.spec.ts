import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { AuthService } from './auth.service';
import { PrismaService } from '../prisma/prisma.service';

describe('login account roles', () => {
  const prisma = { users: { findUnique: jest.fn() } };
  const jwt = { signAsync: jest.fn().mockResolvedValue('signed-token') };
  const user = {
    id: 'account-id',
    full_name: 'Nhân viên',
    email: 'staff@example.test',
    phone: null,
    password_hash: bcrypt.hashSync('synthetic-password', 4),
    role: 'STAFF',
  };
  let service: AuthService;
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.users.findUnique.mockResolvedValue(user);
    service = new AuthService(
      prisma as unknown as PrismaService,
      jwt as unknown as JwtService,
    );
  });

  it.each(['ADMIN', 'STAFF', 'SHIPPER'])(
    'issues only current supported roles for a %s account',
    async (role) => {
      prisma.users.findUnique.mockResolvedValue({ ...user, role });
      const result = await service.login(user.email, 'synthetic-password');
      const normalized = role === 'SHIPPER' ? 'STAFF' : role;
      expect(result.user.role).toBe(normalized);
      expect(jwt.signAsync).toHaveBeenCalledWith({
        sub: user.id,
        email: user.email,
        role: normalized,
      });
      expect(JSON.stringify(result)).not.toContain('password_hash');
    },
  );

  it('does not issue tokens for an unsupported current role', async () => {
    prisma.users.findUnique.mockResolvedValue({ ...user, role: 'MANAGER' });
    await expect(
      service.login(user.email, 'synthetic-password'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it.each([null, user])(
    'rejects invalid credentials without issuing tokens',
    async (account) => {
      prisma.users.findUnique.mockResolvedValue(account);
      await expect(
        service.login(user.email, 'wrong-password'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(jwt.signAsync).not.toHaveBeenCalled();
    },
  );
});
