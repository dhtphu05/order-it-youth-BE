import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AdminCreateUserDto,
  AdminUpdateUserDto,
  AdminUserListQueryDto,
} from './admin-user.dto';

const TEST_PASSWORD = 'synthetic-password';

describe('account role validation', () => {
  it.each([AdminCreateUserDto, AdminUpdateUserDto, AdminUserListQueryDto])(
    'rejects the removed delivery-only role for %p',
    async (Dto) => {
      const dto = plainToInstance(Dto as typeof AdminCreateUserDto, {
        full_name: 'Nhân viên',
        email: 'staff@example.test',
        password: TEST_PASSWORD,
        role: 'SHIPPER',
      });
      expect(await validate(dto)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            property: 'role',
            constraints: expect.objectContaining({
              isEnum: expect.any(String),
            }),
          }),
        ]),
      );
    },
  );

  it.each(['ADMIN', 'STAFF'])('accepts supported %s accounts', async (role) => {
    const dto = plainToInstance(AdminCreateUserDto, {
      full_name: 'Nhân viên',
      email: 'staff@example.test',
      password: TEST_PASSWORD,
      role,
    });
    expect(await validate(dto)).toEqual([]);
  });
});
