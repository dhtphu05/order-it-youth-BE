import {
  ArrayMinSize,
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Min,
  Max,
  MaxLength,
  Validate,
  ValidateNested,
} from 'class-validator';
import {
  ValidatorConstraint,
  ValidatorConstraintInterface,
  ValidationArguments,
} from 'class-validator';
import { Transform, Type, type TransformFnParams } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { fulfillment_type, payment_method } from '@prisma/client';

@ValidatorConstraint({ name: 'variantXorCombo', async: false })
class VariantXorComboConstraint implements ValidatorConstraintInterface {
  validate(_: unknown, args: ValidationArguments): boolean {
    const obj = args.object as CheckoutItemDto;
    const hasVariant = Boolean(obj.variant_id);
    const hasCombo = Boolean(obj.combo_id);
    return (hasVariant || hasCombo) && !(hasVariant && hasCombo);
  }

  defaultMessage(): string {
    return 'variant_id hoặc combo_id phải được cung cấp (và không đồng thời).';
  }
}

export class CheckoutItemDto {
  @ApiPropertyOptional({
    description: 'ID của biến thể sản phẩm, chỉ truyền nếu item là variant.',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  variant_id?: string;

  @ApiPropertyOptional({
    description: 'ID của combo, chỉ truyền nếu item là combo.',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  combo_id?: string;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: 2147483647 })
  @Validate(VariantXorComboConstraint)
  @Transform(integerInput)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  quantity: number;

  @ApiProperty({
    description: 'Version giá mà FE lưu, dùng để kiểm tra lệch giá.',
    type: 'integer',
    format: 'int64',
    minimum: 1,
    maximum: Number.MAX_SAFE_INTEGER,
    example: 1700000000,
  })
  @Transform(integerInput)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  price_version: number;

  @ApiPropertyOptional({
    description:
      'Đơn giá mà FE đang hiển thị, dùng để thông báo chi tiết khi giá thay đổi.',
    type: 'integer',
    minimum: 0,
    maximum: 2147483647,
    example: 120000,
  })
  @Transform(integerInput)
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2147483647)
  client_price_vnd?: number;
}

function integerInput({ value }: TransformFnParams) {
  return typeof value === 'string' && /^\d+$/.test(value)
    ? Number(value)
    : value;
}

export class CheckoutOrderDto {
  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  full_name?: string;

  @ApiPropertyOptional({ description: 'Số điện thoại khách hàng.' })
  @IsString()
  @IsOptional()
  @Matches(/^[0-9+]{8,15}$/, {
    message: 'Số điện thoại không hợp lệ.',
  })
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  address?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  note?: string;

  @ApiPropertyOptional({
    enum: fulfillment_type,
    default: fulfillment_type.PICKUP_SCHOOL,
  })
  @IsOptional()
  @IsEnum(fulfillment_type)
  fulfillment_type?: fulfillment_type;

  @ApiPropertyOptional({
    enum: payment_method,
    default: payment_method.VIETQR,
  })
  @IsOptional()
  @IsEnum(payment_method)
  payment_method?: payment_method;

  @ApiPropertyOptional({
    description: 'Mã coupon nếu có.',
    deprecated: true,
    example: 'SUMMER2024',
  })
  @IsOptional()
  @IsString()
  coupon_code?: string;

  @ApiPropertyOptional({
    description:
      'Optional referral code that associates the order with a specific team.',
  })
  @IsOptional()
  @IsString()
  team_ref_code?: string;

  @ApiProperty({
    description: 'Scope để đảm bảo idempotent (ví dụ checkout:session-abc).',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  @Matches(/^(?!public-sale:).+$/, {
    message: 'Scope public-sale được dành riêng cho checkout TNV.',
  })
  idem_scope: string;

  @ApiProperty({
    description: 'Key duy nhất trong scope, thường là UUID.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  idem_key: string;

  @ApiProperty({ type: () => [CheckoutItemDto], minItems: 1, maxItems: 100 })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CheckoutItemDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  items: CheckoutItemDto[];
}
