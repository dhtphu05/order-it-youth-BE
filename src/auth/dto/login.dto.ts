import { ApiProperty } from '@nestjs/swagger';
import { isEmail, IsString, MinLength, ValidateBy } from 'class-validator';

export const LOGIN_USERNAME_PATTERN = /^[a-z][a-z0-9]{0,59}$/i;

export class LoginDto {
  @ApiProperty({
    description: 'Account email or username.',
    example: 'dhtphu',
  })
  @ValidateBy({
    name: 'isLoginIdentifier',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'string' &&
        (isEmail(value) || LOGIN_USERNAME_PATTERN.test(value)),
      defaultMessage: () => 'email must be a valid email or username',
    },
  })
  email: string;

  @ApiProperty({ minLength: 5, example: 'A7T5X' })
  @IsString()
  @MinLength(5)
  password: string;
}
