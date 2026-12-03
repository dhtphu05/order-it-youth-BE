import { ApiProperty } from '@nestjs/swagger';
import { OrderResponseDto } from '../../orders/dto/order-response.dto';
import { PaymentIntentResponseDto } from '../../orders/dto/payment-intent-response.dto';

export class PublicSaleSellerDto {
  @ApiProperty()
  name: string;

  @ApiProperty()
  team_name: string;
}

export class PublicSaleResponseDto {
  @ApiProperty({ type: () => OrderResponseDto })
  order: OrderResponseDto;

  @ApiProperty({ type: () => PaymentIntentResponseDto })
  payment: PaymentIntentResponseDto;

  @ApiProperty({ type: () => PublicSaleSellerDto })
  seller: PublicSaleSellerDto;
}
