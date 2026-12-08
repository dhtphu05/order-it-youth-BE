import {
  ApiProperty,
  ApiPropertyOptional,
  IntersectionType,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsISO8601,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';

const maxQuantity = 2_147_483_647;
const maxRows = 200;
const candidatePaymentStatuses = ['PENDING', 'SUCCESS'] as const;
const dispatchActions = ['DISPATCH', 'NEEDS_STOCK', 'READY'] as const;
const settlementActions = ['RETURN_CENTRAL', 'WRITE_OFF_DAMAGED'] as const;
const mineFocusOptions = ['DELIVERY', 'PAYMENT', 'COMPLETED', 'ALL'] as const;
export const warehousePhases = [
  'AT_CENTRAL',
  'NEEDS_STOCK',
  'AT_LEADER',
  'AT_VOLUNTEER',
  'DELIVERED',
  'CANCELLED',
  'NOT_BATCHED',
] as const;
export type WarehousePhase = (typeof warehousePhases)[number];

function trimText({ value }: { value: unknown }) {
  return typeof value === 'string' ? value.trim() : value;
}

function parseBoolean({ value }: { value: unknown }) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

export class TeamWarehouseScopeDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  teamId!: string;
}

export class TeamVolunteerHoldingsQueryDto extends TeamWarehouseScopeDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsUUID()
  volunteerId?: string;
}

export class AdminWarehouseStockQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  teamId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  leaderId?: string;
}

export class AdminWarehouseBatchesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  teamId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  leaderId?: string;
}

class WarehousePreviewLeaderDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  teamId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  leaderId!: string;
}

class WarehouseOrderDateRangeDto {
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;
}

export class AdminWarehousePreviewDto extends WarehouseOrderDateRangeDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsUUID()
  teamId?: string;

  @ApiPropertyOptional({ type: [WarehousePreviewLeaderDto] })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsArray()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => WarehousePreviewLeaderDto)
  leaders?: WarehousePreviewLeaderDto[];
}

export class TeamWarehousePageDto extends PaginationQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  teamId!: string;
}

export class TeamWarehouseSearchDto extends TeamWarehousePageDto {
  @ApiPropertyOptional({ maxLength: 160 })
  @IsOptional()
  @Transform(trimText)
  @IsString()
  @MaxLength(160)
  q?: string;
}

export class WarehouseCandidateFiltersDto extends WarehouseOrderDateRangeDto {
  @ApiPropertyOptional({ maxLength: 160 })
  @IsOptional()
  @Transform(trimText)
  @IsString()
  @MaxLength(160)
  q?: string;

  @ApiPropertyOptional({ enum: candidatePaymentStatuses })
  @IsOptional()
  @IsIn(candidatePaymentStatuses)
  paymentStatus?: (typeof candidatePaymentStatuses)[number];

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  volunteerId?: string;
}

export class WarehouseCandidatesQueryDto extends IntersectionType(
  TeamWarehousePageDto,
  WarehouseCandidateFiltersDto,
) {}

export class TeamWarehouseOrdersQueryDto extends TeamWarehouseSearchDto {
  @ApiPropertyOptional({ enum: ['CASH', 'TRANSFER'] })
  @IsOptional()
  @IsIn(['CASH', 'TRANSFER'])
  paymentMethod?: 'CASH' | 'TRANSFER';

  @ApiPropertyOptional({ enum: warehousePhases })
  @IsOptional()
  @IsIn(warehousePhases)
  phase?: WarehousePhase;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  volunteerId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(parseBoolean)
  @IsBoolean()
  pendingRecovery?: boolean;
}

export class TeamWarehouseMineQueryDto extends TeamWarehouseSearchDto {
  @ApiPropertyOptional({ enum: ['CASH', 'TRANSFER'] })
  @IsOptional()
  @IsIn(['CASH', 'TRANSFER'])
  paymentMethod?: 'CASH' | 'TRANSFER';

  @ApiPropertyOptional({ enum: mineFocusOptions, default: 'ALL' })
  @IsOptional()
  @IsIn(mineFocusOptions)
  focus?: (typeof mineFocusOptions)[number];
}

export class TeamWarehouseStockOrdersQueryDto extends TeamWarehouseSearchDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  variantId!: string;
}

export class AdminWarehouseStockOrdersQueryDto extends TeamWarehouseStockOrdersQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  leaderId!: string;
}

class WarehouseOrderIdsDto {
  @ApiProperty({ type: [String], minItems: 1 })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsUUID('all', { each: true })
  orderIds!: string[];
}

export class WarehouseAllCandidatesDto {
  @ApiProperty({ enum: ['ALL'] })
  @IsIn(['ALL'])
  mode!: 'ALL';

  @ApiProperty({ type: WarehouseCandidateFiltersDto })
  @IsObject()
  @ValidateNested()
  @Type(() => WarehouseCandidateFiltersDto)
  filters!: WarehouseCandidateFiltersDto;

  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayUnique()
  @IsUUID('all', { each: true })
  excludedOrderIds!: string[];

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedCount!: number;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  requestId!: string;
}

export class CreateTeamWarehouseBatchDto {
  @ApiPropertyOptional({ type: [String], minItems: 1 })
  @ValidateIf(
    (input: CreateTeamWarehouseBatchDto, value: unknown) =>
      value !== undefined || input.selection === undefined,
  )
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsUUID('all', { each: true })
  orderIds?: string[];

  @ApiPropertyOptional({ type: WarehouseAllCandidatesDto })
  @ValidateIf(
    (input: CreateTeamWarehouseBatchDto, value: unknown) =>
      value !== undefined || input.orderIds === undefined,
  )
  @IsObject()
  @ValidateNested()
  @Type(() => WarehouseAllCandidatesDto)
  selection?: WarehouseAllCandidatesDto;

  @ApiProperty({ maxLength: 120 })
  @Transform(trimText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  teamId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  leaderId!: string;
}

export class DispatchTeamWarehouseBatchDto extends WarehouseOrderIdsDto {
  @ApiProperty({ enum: dispatchActions })
  @IsIn(dispatchActions)
  action!: (typeof dispatchActions)[number];
}

export class HandoverTeamWarehouseBatchDto extends WarehouseOrderIdsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  volunteerId!: string;

  @ApiPropertyOptional({
    type: 'array',
    items: { type: 'string', format: 'uuid' },
    minItems: 1,
    maxItems: maxRows,
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(maxRows)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  reconcileDeliveredOrderIds?: string[];
}

export class CancelWarehouseBombDto {
  @ApiProperty({ maxLength: 500 })
  @Transform(trimText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

export class ReportWarehousePaidRefusalDto extends CancelWarehouseBombDto {
  @ApiPropertyOptional({ format: 'date-time' })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsDateString()
  expectedUpdatedAt?: string;
}

export class WarehouseDeliveryAttemptDto {
  @ApiProperty({ minimum: 0, maximum: maxQuantity })
  @IsInt()
  @Min(0)
  @Max(maxQuantity)
  expectedDeliveryAttempts!: number;
}

export class ReportWarehouseDeliveryFailureDto extends WarehouseDeliveryAttemptDto {
  @ApiProperty({ maxLength: 500 })
  @Transform(trimText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

export class ConfirmWarehouseDeliveryDto {
  @ApiPropertyOptional({ minimum: 0, maximum: maxQuantity })
  @ValidateIf(
    (input: ConfirmWarehouseDeliveryDto, value: unknown) =>
      value !== undefined || input.allowUnrecordedHandover === true,
  )
  @IsInt()
  @Min(0)
  @Max(maxQuantity)
  expectedDeliveryAttempts?: number;

  @ApiPropertyOptional({ type: Boolean })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsBoolean()
  allowUnrecordedHandover?: boolean;
}

export class WarehouseDeliveryResultDto {
  @ApiProperty({ type: Boolean, example: true })
  ok!: true;
}

class RecoverWarehouseItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  variantId!: string;

  @ApiProperty({ minimum: 0, maximum: maxQuantity })
  @IsInt()
  @Min(0)
  @Max(maxQuantity)
  good!: number;

  @ApiProperty({ minimum: 0, maximum: maxQuantity })
  @IsInt()
  @Min(0)
  @Max(maxQuantity)
  damaged!: number;
}

class SettleWarehouseItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  variantId!: string;

  @ApiProperty({ minimum: 1, maximum: maxQuantity })
  @IsInt()
  @Min(1)
  @Max(maxQuantity)
  quantity!: number;
}

export class RecoverWarehouseOrderDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  requestId!: string;

  @ApiProperty({
    type: [RecoverWarehouseItemDto],
    maxItems: maxRows,
    minItems: 1,
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(maxRows)
  @ArrayUnique((item: RecoverWarehouseItemDto) => item?.variantId)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => RecoverWarehouseItemDto)
  items!: RecoverWarehouseItemDto[];
}

export class SettleWarehouseStockDto extends TeamWarehouseScopeDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  leaderId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  requestId!: string;

  @ApiProperty({ enum: settlementActions })
  @IsIn(settlementActions)
  action!: (typeof settlementActions)[number];

  @ApiProperty({
    type: [SettleWarehouseItemDto],
    maxItems: maxRows,
    minItems: 1,
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(maxRows)
  @ArrayUnique((item: SettleWarehouseItemDto) => item?.variantId)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => SettleWarehouseItemDto)
  items!: SettleWarehouseItemDto[];
}
