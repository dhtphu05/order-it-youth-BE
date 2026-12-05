import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  fulfillment_type,
  OrderStatus,
  payment_method,
  payment_status,
} from '@prisma/client';

export class PaymentIntentBankDto {
  @ApiProperty({ description: 'Mã ngân hàng nhận chuyển khoản' })
  bank_code: string;

  @ApiProperty({ description: 'Số tài khoản nhận chuyển khoản' })
  account_no: string;

  @ApiProperty({ description: 'Chủ tài khoản nhận chuyển khoản' })
  account_name: string;
}

export class PaymentIntentResponseDto {
  @ApiProperty()
  order_code: string;

  @ApiProperty({ enum: payment_status })
  payment_status: payment_status;

  @ApiProperty({ enum: payment_method })
  payment_method: payment_method;

  @ApiProperty({ enum: OrderStatus })
  order_status: OrderStatus;

  @ApiProperty({ enum: fulfillment_type })
  fulfillment_type: fulfillment_type;

  @ApiProperty()
  is_public_sale: boolean;

  @ApiPropertyOptional()
  qr_image_url?: string;

  @ApiPropertyOptional()
  qr_download_url?: string;

  @ApiProperty({ type: 'integer' })
  amount_vnd: number;

  @ApiProperty()
  transfer_content: string;

  @ApiProperty({ type: () => PaymentIntentBankDto })
  bank: PaymentIntentBankDto;
}
