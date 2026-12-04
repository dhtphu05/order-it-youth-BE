import { UnauthorizedException } from '@nestjs/common';
import { user_role } from '@prisma/client';
import { isUUID } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';

export function normalizeAccountRole(role: unknown): user_role {
  if (role === 'ADMIN') return user_role.ADMIN;
  // During rollout, former delivery accounts have the same permissions as STAFF.
  if (role === 'STAFF' || role === 'SHIPPER') return user_role.STAFF;
  throw new UnauthorizedException('INVALID_ACCOUNT_ROLE');
}

export async function loadAuthenticatedUser(
  prisma: PrismaService,
  subject: unknown,
) {
  if (typeof subject !== 'string' || !isUUID(subject)) {
    throw new UnauthorizedException('Invalid JWT subject');
  }
  const user = await prisma.users.findUnique({
    where: { id: subject },
    select: { id: true, full_name: true, email: true, phone: true, role: true },
  });
  if (!user) throw new UnauthorizedException('ACCOUNT_NOT_FOUND');
  return { ...user, role: normalizeAccountRole(user.role) };
}

export type AuthenticatedUser = Awaited<
  ReturnType<typeof loadAuthenticatedUser>
>;
