import { ApiPropertyOptional } from '@nestjs/swagger';
import { shipment_status } from '@prisma/client';
import { OrderResponseDto } from '../../orders/dto/order-response.dto';

class TeamOrderShipmentDto {
  @ApiPropertyOptional({ enum: shipment_status })
  status?: shipment_status;

  @ApiPropertyOptional()
  assigned_user_id?: string | null;

  @ApiPropertyOptional()
  assigned_name?: string | null;

  @ApiPropertyOptional()
  assigned_phone?: string | null;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  pickup_eta?: Date | null;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  delivered_at?: Date | null;
}

export class TeamOrderResponseDto extends OrderResponseDto {
  @ApiPropertyOptional()
  warehouse_workflow_version?: number;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  created_at?: Date;

  @ApiPropertyOptional()
  address?: string | null;

  @ApiPropertyOptional()
  note?: string | null;

  @ApiPropertyOptional()
  referral_code?: string;

  @ApiPropertyOptional({ type: () => TeamOrderShipmentDto })
  shipment?: TeamOrderShipmentDto | null;
}
