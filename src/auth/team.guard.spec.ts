import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TeamGuard } from './team.guard';

describe('TeamGuard membership roles', () => {
  const prisma = { team_members: { findMany: jest.fn() } };
  const guard = new TeamGuard(prisma as unknown as PrismaService);
  const current = (user: unknown = { id: 'staff-id', role: 'STAFF' }) => {
    const request: { user: unknown; teamContext?: unknown } = { user };
    return {
      request,
      context: {
        switchToHttp: () => ({ getRequest: () => request }),
      } as ExecutionContext,
    };
  };
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.team_members.findMany.mockResolvedValue([]);
  });

  it.each(['STAFF', 'MANAGER', 'SHIPPER'])(
    'retains valid %s membership with canonical STAFF delivery responsibility',
    async (role) => {
      prisma.team_members.findMany.mockResolvedValue([
        { team_id: 'team-a', role },
      ]);
      const context = current();
      await expect(guard.canActivate(context.context)).resolves.toBe(true);
      expect(context.request.teamContext).toEqual({
        teamIds: ['team-a'],
        rolesByTeam: { 'team-a': role === 'SHIPPER' ? 'STAFF' : role },
      });
      expect(prisma.team_members.findMany).toHaveBeenCalledWith({
        where: { user_id: 'staff-id' },
      });
    },
  );

  it.each(['MEMBER', 'ADMIN', '', 'staff'])(
    'does not grant team access from an unsupported %s membership',
    async (role) => {
      prisma.team_members.findMany.mockResolvedValue([
        { team_id: 'team-a', role },
      ]);
      const context = current();
      await expect(guard.canActivate(context.context)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(context.request.teamContext).toBeUndefined();
    },
  );

  it('limits a multi-team context to valid memberships', async () => {
    prisma.team_members.findMany.mockResolvedValue([
      { team_id: 'team-a', role: 'STAFF' },
      { team_id: 'team-b', role: 'MEMBER' },
      { team_id: 'team-c', role: 'MANAGER' },
    ]);
    const context = current();
    await guard.canActivate(context.context);
    expect(context.request.teamContext).toEqual({
      teamIds: ['team-a', 'team-c'],
      rolesByTeam: { 'team-a': 'STAFF', 'team-c': 'MANAGER' },
    });
  });

  it('keeps current ADMIN access without requiring a team membership', async () => {
    const context = current({ id: 'admin-id', role: 'ADMIN' });
    await expect(guard.canActivate(context.context)).resolves.toBe(true);
    expect(context.request.teamContext).toEqual({
      teamIds: [],
      rolesByTeam: {},
      isAdmin: true,
    });
    expect(prisma.team_members.findMany).not.toHaveBeenCalled();
  });

  it('requires authentication before looking up memberships', async () => {
    await expect(
      guard.canActivate(current(null).context),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.team_members.findMany).not.toHaveBeenCalled();
  });

  it('requires an actual membership for STAFF', async () => {
    await expect(guard.canActivate(current().context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('does not treat MANAGER as an account role', async () => {
    prisma.team_members.findMany.mockResolvedValue([
      { team_id: 'team-a', role: 'MANAGER' },
    ]);
    await expect(
      guard.canActivate(current({ id: 'invalid', role: 'MANAGER' }).context),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.team_members.findMany).not.toHaveBeenCalled();
  });
});
