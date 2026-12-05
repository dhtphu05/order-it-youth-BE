import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { payment_method } from '@prisma/client';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  Validate,
  ValidateNested,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { CheckoutItemDto } from '../../orders/dto/checkout-order.dto';
import { normalizeCustomerName } from '../../orders/helpers/public-sale.helper';

@ValidatorConstraint({ name: 'saleItems', async: false })
class SaleItemsConstraint implements ValidatorConstraintInterface {
  validate(items: unknown): boolean {
    return (
      Array.isArray(items) &&
      items.every((value: unknown) => {
        if (!value || typeof value !== 'object') return false;
        const item = value as Record<string, unknown>;
        return (
          Boolean(item.variant_id) !== Boolean(item.combo_id) &&
          typeof item.quantity === 'number' &&
          Number.isSafeInteger(item.quantity) &&
          item.quantity >= 1 &&
          typeof item.price_version === 'number' &&
          Number.isSafeInteger(item.price_version) &&
          item.price_version >= 1
        );
      })
    );
  }
  defaultMessage(): string {
    return 'Mỗi mục cần đúng một variant_id hoặc combo_id, số lượng và phiên bản giá hợp lệ.';
  }
}

export class PublicSaleDto {
  @ApiProperty({ maxLength: 60 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? normalizeCustomerName(value) : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  customer_name: string;

  @ApiPropertyOptional({ description: 'Số điện thoại liên hệ của khách hàng.' })
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const phone = value.trim();
    return phone ? phone.replace(/[\s().-]/g, '') : undefined;
  })
  @IsOptional()
  @IsString()
  @Matches(/^\+?\d{8,15}$/, { message: 'Số điện thoại không hợp lệ.' })
  customer_phone?: string;

  @ApiPropertyOptional({
    enum: [payment_method.CASH, payment_method.VIETQR],
    default: payment_method.VIETQR,
  })
  @IsOptional()
  @IsIn([payment_method.CASH, payment_method.VIETQR])
  payment_method?: typeof payment_method.CASH | typeof payment_method.VIETQR;

  @ApiProperty({ minLength: 5, maxLength: 5, writeOnly: true })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @Matches(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/)
  seller_code: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  idem_key: string;

  @ApiProperty({ type: () => [CheckoutItemDto], minItems: 1, maxItems: 50 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CheckoutItemDto)
  @Validate(SaleItemsConstraint)
  items: CheckoutItemDto[];
}
