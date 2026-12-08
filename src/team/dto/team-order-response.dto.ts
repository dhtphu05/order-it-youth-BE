import { ApiPropertyOptional } from '@nestjs/swagger';
import { shipment_status } from '@prisma/client';
import { OrderResponseDto } from '../../orders/dto/order-response.dto';
import { deliveryStatuses, type DeliveryStatus } from '../../admin/warehouse/warehouse-legacy-policy';
import { warehousePhases, type WarehousePhase } from '../../admin/warehouse/team-warehouse-dto';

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

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  warehouse_batch_id?: string;

  @ApiPropertyOptional({ enum: deliveryStatuses })
  delivery_status?: DeliveryStatus;

  @ApiPropertyOptional({ enum: warehousePhases, nullable: true })
  warehouse_phase?: WarehousePhase | null;

  @ApiPropertyOptional({ type: Boolean })
  legacy_delivery_blocked?: boolean;

  @ApiPropertyOptional({
    type: Boolean,
    description: 'Legacy delivery completion requires a recorded handover.',
  })
  legacy_completion_blocked?: boolean;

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
