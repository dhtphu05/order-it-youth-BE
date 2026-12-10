import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { payment_method, payment_status } from '@prisma/client';
import { warehousePhases, type WarehousePhase } from './team-warehouse-dto';
import type {
  summarizeWarehouseBatch,
  WarehouseItem,
} from './team-warehouse-read-model';
import {
  deliveryStatuses,
  type DeliveryStatus,
} from './warehouse-legacy-policy';

class WarehouseQuantityDto {
  @ApiProperty()
  variantId!: string;

  @ApiProperty({ type: String, nullable: true })
  sku!: string | null;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: 'integer', minimum: 0 })
  quantity!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  teamSupply!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  centralRemaining!: number;
}

class WarehouseOrderItemDto
  extends WarehouseQuantityDto
  implements WarehouseItem
{
  @ApiProperty({ type: 'integer', minimum: 0 })
  leaderHeld!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  volunteerHeld!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  recoverableQty!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  recoveredGood!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  recoveredDamaged!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  customerReceived!: number;
}

class WarehousePickListItemDto extends WarehouseQuantityDto {
  @ApiProperty({ type: 'integer', minimum: 0 })
  centralRequired!: number;
}

class WarehouseOrderDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  batchId!: string | null;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  customerName!: string;

  @ApiProperty({ type: 'integer', nullable: true })
  amountVnd!: number | null;

  @ApiProperty({ enum: payment_method, nullable: true })
  paymentMethod!: payment_method | null;

  @ApiProperty({ enum: payment_status })
  paymentStatus!: payment_status;

  @ApiPropertyOptional({ enum: ['VOLUNTEER_CONFIRMATION'] })
  paymentSource?: 'VOLUNTEER_CONFIRMATION';

  @ApiProperty({ enum: warehousePhases })
  phase!: WarehousePhase;

  @ApiProperty({ enum: deliveryStatuses })
  deliveryStatus!: DeliveryStatus;

  @ApiPropertyOptional({ enum: ['WAITING', 'NEEDS_STOCK'], nullable: true })
  dispatchStatus?: 'WAITING' | 'NEEDS_STOCK' | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  volunteerId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  volunteerName!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  suggestedVolunteerId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  suggestedVolunteerName!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  leaderHandedOverAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  volunteerHandedOverAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  customerHandedOverAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  updatedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  bombedAt!: string | null;

  @ApiProperty({ type: String, nullable: true })
  cancelledReason!: string | null;

  @ApiProperty({ type: 'integer', minimum: 0 })
  deliveryAttempts!: number;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  deliveryFailedAt!: string | null;

  @ApiProperty({ type: String, nullable: true })
  deliveryFailedReason!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  refusalReason?: string | null;

  @ApiProperty()
  canConfirmPayment!: boolean;

  @ApiProperty()
  canDeliver!: boolean;

  @ApiPropertyOptional({ type: Boolean })
  canRecordDeliveryBeforeHandover?: boolean;

  @ApiPropertyOptional({ type: Boolean })
  deliveryHandoverPending?: boolean;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  reconcileHandoverVolunteerId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  reconcileHandoverVolunteerName?: string | null;

  @ApiProperty()
  canReportDeliveryFailure!: boolean;

  @ApiProperty()
  canRetryDelivery!: boolean;

  @ApiProperty()
  canReportPaidRefusal!: boolean;

  @ApiProperty()
  canCancelBomb!: boolean;

  @ApiProperty()
  canRecover!: boolean;

  @ApiProperty({ type: [WarehouseOrderItemDto] })
  items!: WarehouseOrderItemDto[];
}

export class WarehouseOrderListDto {
  @ApiProperty({ type: [WarehouseOrderDto] })
  data!: WarehouseOrderDto[];

  @ApiProperty({ type: 'integer', minimum: 0 })
  total!: number;

  @ApiProperty({ type: 'integer', nullable: true })
  totalAmountVnd!: number | null;
}

class VolunteerHoldingsOrderDto {
  @ApiProperty()
  code!: string;

  @ApiProperty({ type: 'integer', minimum: 1 })
  quantity!: number;
}

class VolunteerHoldingsItemDto {
  @ApiProperty()
  key!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  variantId!: string | null;

  @ApiProperty()
  name!: string;

  @ApiProperty({
    type: 'integer',
    description: 'Recorded holdings minus deliveries without an order-specific handover.',
  })
  balance!: number;

  @ApiProperty({ type: [VolunteerHoldingsOrderDto] })
  pendingOrders!: VolunteerHoldingsOrderDto[];
}

export class VolunteerHoldingsDto {
  @ApiProperty({ type: [VolunteerHoldingsItemDto] })
  items!: VolunteerHoldingsItemDto[];

  @ApiProperty({ type: 'integer', minimum: 0 })
  heldQuantity!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  deficitQuantity!: number;
}

export class WarehouseBatchDetailDto
  implements ReturnType<typeof summarizeWarehouseBatch>
{
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  teamId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  teamName!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  leaderId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  leaderName!: string | null;

  @ApiProperty({ type: 'integer', minimum: 0 })
  totalOrders!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  atCentral!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  needsStock!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  atLeader!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  atVolunteer!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  delivered!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  cancelled!: number;

  @ApiProperty({ type: [WarehouseOrderDto] })
  orders!: WarehouseOrderDto[];

  @ApiProperty({ type: [WarehousePickListItemDto] })
  pickList!: WarehousePickListItemDto[];
}
