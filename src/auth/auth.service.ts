import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { users } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { JwtPayload } from './jwt.strategy';
import { normalizeAccountRole } from './authenticated-user';

export type SafeUser = Omit<users, 'password_hash'>;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  private sanitizeUser(user: users): SafeUser {
    const { password_hash, ...rest } = user;
    return { ...rest, role: normalizeAccountRole(user.role) };
  }

  async validateUser(
    identifier: string,
    password: string,
  ): Promise<SafeUser | null> {
    const where = identifier.includes('@')
      ? { email: identifier }
      : { username: identifier.toLowerCase() };
    const user = await this.prisma.users.findUnique({ where });

    if (!user) {
      return null;
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return null;
    }

    return this.sanitizeUser(user);
  }

  async login(identifier: string, password: string) {
    const user = await this.validateUser(identifier, password);

    if (!user) {
      throw new UnauthorizedException('INVALID_CREDENTIALS');
    }

    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
    };

    const accessToken = await this.jwtService.signAsync(payload);

    return {
      access_token: accessToken,
      user: {
        id: user.id,
        full_name: user.full_name,
        email: user.email,
        role: user.role,
      },
    };
  }
}
