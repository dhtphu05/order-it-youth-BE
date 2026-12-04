import { Type, Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { CheckoutItemDto } from '../orders/dto/checkout-order.dto';
import { OrderResponseDto } from '../orders/dto/order-response.dto';
import { PaymentIntentResponseDto } from '../orders/dto/payment-intent-response.dto';

export class PublicSaleCheckoutDto {
  @ApiProperty({ minLength: 1, maxLength: 60 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  @Matches(/^[^\u0000-\u001f\u007f]+$/u, {
    message: 'Tên khách không được chứa ký tự điều khiển.',
  })
  customer_name: string;

  @ApiProperty({
    minLength: 5,
    maxLength: 5,
    pattern: '^[A-Z0-9]{5}$',
    writeOnly: true,
  })
  @IsString()
  @Matches(/^[A-Z0-9]{5}$/)
  seller_code: string;

  @ApiProperty({ minLength: 1, maxLength: 64 })
  @IsString()
  @MaxLength(64)
  @Matches(/\S/)
  idem_key: string;

  @ApiProperty({ type: () => [CheckoutItemDto], minItems: 1, maxItems: 100 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @Type(() => CheckoutItemDto)
  @ValidateNested({ each: true })
  items: CheckoutItemDto[];
}

export class PublicSaleSellerDto {
  @ApiProperty() name: string;
  @ApiProperty() team_name: string;
}

export class PublicSaleCheckoutResponseDto {
  @ApiProperty({ type: () => OrderResponseDto }) order: OrderResponseDto;
  @ApiProperty({ type: () => PaymentIntentResponseDto })
  payment: PaymentIntentResponseDto;
  @ApiProperty({ type: () => PublicSaleSellerDto }) seller: PublicSaleSellerDto;
}

export class SaleCredentialDto {
  @ApiProperty({ format: 'uuid' }) member_id: string;
  @ApiProperty({ format: 'uuid' }) user_id: string;
  @ApiProperty() seller_name: string;
  @ApiProperty({ format: 'uuid' }) team_id: string;
  @ApiProperty() team_name: string;
  @ApiProperty() team_active: boolean;
  @ApiProperty({ enum: ['NOT_ISSUED', 'ACTIVE', 'REVOKED'] }) status:
    'NOT_ISSUED' | 'ACTIVE' | 'REVOKED';
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  updated_at: string | null;
}

export class SaleCredentialListDto {
  @ApiProperty({ type: () => [SaleCredentialDto] }) data: SaleCredentialDto[];
  @ApiProperty({ type: 'integer' }) total: number;
}

export class IssuedSaleCodeDto {
  @ApiProperty({ format: 'uuid' }) member_id: string;
  @ApiProperty({ enum: ['ACTIVE'] }) status: 'ACTIVE';
}

export class RotateSaleCodeDto {
  @ApiProperty({
    pattern: '^[A-Z0-9]{5}$',
    writeOnly: true,
    description:
      'Mã ngẫu nhiên do trình duyệt quản trị tạo, chỉ dùng trong request.',
  })
  @IsString()
  @Matches(/^[A-Z0-9]{5}$/)
  seller_code: string;
}

export class RevokedSaleCodeDto {
  @ApiProperty({ format: 'uuid' }) member_id: string;
  @ApiProperty({ enum: ['REVOKED'] }) status: 'REVOKED';
}
