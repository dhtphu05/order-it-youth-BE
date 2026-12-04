import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import { validateSync } from 'class-validator';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { PrismaService } from '../prisma/prisma.service';

describe('login account roles', () => {
  const hashPassword = bcrypt as {
    hashSync(value: string, rounds: number): string;
  };
  const prisma = { users: { findUnique: jest.fn() } };
  const jwt = { signAsync: jest.fn().mockResolvedValue('signed-token') };
  const user = {
    id: 'account-id',
    full_name: 'Nhân viên',
    email: 'staff@example.test',
    phone: null,
    password_hash: hashPassword.hashSync('synthetic-password', 4),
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

  it('accepts a five-character confirmation code with a username', async () => {
    const identifier = 'DHTPhu';
    const password = 'AB2CD';
    const credentials = Object.assign(new LoginDto(), {
      email: identifier,
      password,
    });
    expect(validateSync(credentials)).toHaveLength(0);

    prisma.users.findUnique.mockResolvedValue({
      ...user,
      username: 'dhtphu',
      password_hash: hashPassword.hashSync(password, 4),
    });
    await expect(service.login(identifier, password)).resolves.toMatchObject({
      user: { id: user.id, email: user.email, role: 'STAFF' },
    });
    expect(prisma.users.findUnique).toHaveBeenCalledWith({
      where: { username: 'dhtphu' },
    });
  });

  it('keeps existing email credentials valid and rejects malformed usernames', () => {
    const credentials = (email: string, password: string) =>
      Object.assign(new LoginDto(), { email, password });

    expect(
      validateSync(credentials(user.email, 'synthetic-password')),
    ).toHaveLength(0);
    expect(validateSync(credentials('invalid user', 'AB2CD'))).toHaveLength(1);
    expect(validateSync(credentials('dhtphu', 'AB2C'))).toHaveLength(1);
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
