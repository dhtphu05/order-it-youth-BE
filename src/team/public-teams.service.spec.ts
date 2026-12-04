import { PublicTeamsService } from './public-teams.service';

it('keeps membership role distinct from account role for assignment candidates', async () => {
  const prisma = {
    teams: { findUnique: jest.fn().mockResolvedValue({ id: 'team-1' }) },
    team_members: { findMany: jest.fn().mockResolvedValue([
      { role: 'MANAGER', user: { id: 'user-1', full_name: 'Quản lý', phone: null, role: 'STAFF' } },
      { role: 'MANAGER', user: { id: 'user-2', full_name: 'Quản trị viên', phone: null, role: 'ADMIN' } },
    ]) },
  };
  const result = await new PublicTeamsService(prisma as any).getTeamMembers('IT');
  expect(result).toEqual([
    { id: 'user-1', full_name: 'Quản lý', phone: null, role: 'MANAGER', account_role: 'STAFF' },
    { id: 'user-2', full_name: 'Quản trị viên', phone: null, role: 'MANAGER', account_role: 'ADMIN' },
  ]);
  expect(prisma.team_members.findMany).toHaveBeenCalledWith(expect.objectContaining({ include: { user: { select: expect.objectContaining({ role: true }) } } }));
});
