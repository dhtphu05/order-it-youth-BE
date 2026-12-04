import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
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
  @ApiProperty({ minLength: 1, maxLength: 60 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? normalizeCustomerName(value) : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  customer_name: string;

  @ApiProperty({
    minLength: 5,
    maxLength: 5,
    pattern: '^[A-Z0-9]{5}$',
    description: 'Mã do quản trị viên cấp cho TNV.',
    writeOnly: true,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @Matches(/^[A-Z0-9]{5}$/)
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
