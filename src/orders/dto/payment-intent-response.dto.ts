import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrderStatus, payment_status } from '@prisma/client';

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

  @ApiProperty({ type: 'integer' })
  amount_vnd: number;

  @ApiProperty()
  transfer_content: string;

  @ApiProperty({ type: () => PaymentIntentBankDto })
  bank: PaymentIntentBankDto;

  @ApiProperty({ enum: OrderStatus })
  order_status: OrderStatus;

  @ApiProperty()
  is_public_sale: boolean;

  @ApiPropertyOptional({
    description:
      'Đường dẫn API tương đối, chỉ có khi đơn TNV còn nhận thanh toán.',
  })
  qr_image_url?: string;

  @ApiPropertyOptional({
    description:
      'Cùng nguồn ảnh với qr_image_url; client cần giữ đúng MIME khi tải.',
  })
  qr_download_url?: string;
}
