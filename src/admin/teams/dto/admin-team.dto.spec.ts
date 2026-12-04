import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { AdminAddTeamMemberDto } from './admin-team.dto';

describe('AdminAddTeamMemberDto membership roles', () => {
  const userId = '11111111-1111-4111-8111-111111111111';

  it.each(['STAFF', 'MANAGER'])('accepts the %s team role', (role) => {
    const dto = plainToInstance(AdminAddTeamMemberDto, { userId, role });

    expect(validateSync(dto)).toEqual([]);
  });

  it.each(['SHIPPER', 'ADMIN', 'MEMBER', ''])('rejects the %s team role', (role) => {
    const dto = plainToInstance(AdminAddTeamMemberDto, { userId, role });
    const errors = validateSync(dto);

    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          property: 'role',
          constraints: expect.objectContaining({ isIn: expect.any(String) }),
        }),
      ]),
    );
  });
});
