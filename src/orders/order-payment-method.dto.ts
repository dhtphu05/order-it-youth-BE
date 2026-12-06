import { ApiProperty } from '@nestjs/swagger';
import { payment_method } from '@prisma/client';
import { IsEnum, IsIn } from 'class-validator';

export class ChangeOrderPaymentMethodDto {
  @ApiProperty({
    enum: [payment_method.CASH, payment_method.VIETQR],
    description:
      'Order preference only: CASH means payment on receipt by cash or transfer; VIETQR means advance transfer. Does not change the recorded payment channel or payment status.',
  })
  @IsIn([payment_method.CASH, payment_method.VIETQR])
  payment_method: typeof payment_method.CASH | typeof payment_method.VIETQR;

  @ApiProperty({ enum: payment_method })
  @IsEnum(payment_method)
  expected_payment_method: payment_method;
}

export class OrderPaymentMethodResponseDto {
  @ApiProperty({ enum: payment_method })
  payment_method: payment_method;

  @ApiProperty()
  can_edit: boolean;
}
