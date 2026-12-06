import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsDefined,
  IsIn,
  IsInt,
  IsISO8601,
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

const activeOrderStatuses = [
  'CREATED',
  'PAID',
  'FULFILLING',
  'DELIVERY_FAILED',
] as const;
const activePaymentStatuses = ['PENDING', 'SUCCESS'] as const;
const preparationMethods = ['CASH', 'TRANSFER'] as const;
const batchStates = ['ALL', 'UNBATCHED', 'BATCHED'] as const;

export class OrderPreparationFiltersDto {
  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(120)
  q?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  volunteerId?: string;

  @ApiPropertyOptional({ enum: activeOrderStatuses })
  @IsOptional()
  @IsIn(activeOrderStatuses)
  orderStatus?: (typeof activeOrderStatuses)[number];

  @ApiPropertyOptional({ enum: activePaymentStatuses })
  @IsOptional()
  @IsIn(activePaymentStatuses)
  paymentStatus?: (typeof activePaymentStatuses)[number];

  @ApiPropertyOptional({ enum: preparationMethods })
  @IsOptional()
  @IsIn(preparationMethods)
  paymentMethod?: (typeof preparationMethods)[number];

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  variantId?: string;

  @ApiPropertyOptional({ enum: batchStates, default: 'ALL' })
  @IsOptional()
  @IsIn(batchStates)
  batchState?: (typeof batchStates)[number];
}

export class OrderPreparationOrdersQueryDto extends OrderPreparationFiltersDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  teamId!: string;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 15 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 15;
}

export class OrderPreparationSelectionDto {
  @ApiProperty({ enum: ['EXPLICIT', 'ALL'] })
  @IsIn(['EXPLICIT', 'ALL'])
  mode!: 'EXPLICIT' | 'ALL';

  @ApiPropertyOptional({ type: [String], format: 'uuid', maxItems: 5000 })
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(5000)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  orderIds?: string[];

  @ApiPropertyOptional({ type: [String], format: 'uuid', maxItems: 5000 })
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(5000)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  excludedOrderIds?: string[];
}

export class OrderPreparationSummaryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  teamId!: string;

  @ApiProperty({ type: OrderPreparationFiltersDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => OrderPreparationFiltersDto)
  filters!: OrderPreparationFiltersDto;

  @ApiProperty({ type: OrderPreparationSelectionDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => OrderPreparationSelectionDto)
  selection!: OrderPreparationSelectionDto;
}

export class OrderPreparationItemDto {
  @ApiProperty() key!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) sku!: string | null;
  @ApiProperty() quantity!: number;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) variantId!:
    | string
    | null;
  @ApiProperty() isUnresolvedCombo!: boolean;
}

export class OrderPreparationOrderDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() customerName!: string;
  @ApiProperty({ type: String, nullable: true }) volunteerName!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ enum: activeOrderStatuses }) orderStatus!: string;
  @ApiProperty({ enum: activePaymentStatuses }) paymentStatus!: string;
  @ApiProperty({ enum: ['CASH', 'VIETQR', 'MANUAL_TRANSFER'] })
  paymentMethod!: string;
  @ApiProperty() amountVnd!: number;
  @ApiProperty() batched!: boolean;
  @ApiProperty({ type: [OrderPreparationItemDto] })
  items!: OrderPreparationItemDto[];
}

export class OrderPreparationOrdersResponseDto {
  @ApiProperty({ type: [OrderPreparationOrderDto] })
  data!: OrderPreparationOrderDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
}

export class OrderPreparationSummaryResponseDto {
  @ApiProperty() orderCount!: number;
  @ApiProperty() totalAmountVnd!: number;
  @ApiProperty() totalQuantity!: number;
  @ApiProperty() productCount!: number;
  @ApiProperty() unresolvedComboCount!: number;
  @ApiProperty({ type: [OrderPreparationItemDto] })
  items!: OrderPreparationItemDto[];
}
