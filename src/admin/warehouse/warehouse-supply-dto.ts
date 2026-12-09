import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsISO8601,
  IsInt,
  IsNotEmpty,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { TeamWarehouseScopeDto } from './team-warehouse-dto';

const maxQuantity = 2_147_483_647;
const maxRows = 200;

export class WarehouseSupplyScopeDto extends TeamWarehouseScopeDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  leaderId!: string;
}

export class WarehouseSupplyVolunteerDto extends TeamWarehouseScopeDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  volunteerId!: string;
}

export class WarehouseSupplyCutoffDto extends WarehouseSupplyScopeDto {
  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/)
  cutoff!: string;
}

export class CreateWarehouseSupplyPlanDto extends WarehouseSupplyCutoffDto {
  @ApiProperty({ maxLength: 120 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @ApiProperty()
  @Matches(/^[a-f0-9]{64}$/)
  expectedVersion!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  requestId!: string;
}

export class WarehouseSupplyQuantityDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  variantId!: string;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: maxQuantity })
  @IsInt()
  @Min(1)
  @Max(maxQuantity)
  quantity!: number;
}

class WarehouseSupplyRequestDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  requestId!: string;
}

export class ReceiveWarehouseSupplyDto extends WarehouseSupplyRequestDto {
  @ApiProperty({ type: [WarehouseSupplyQuantityDto], maxItems: maxRows })
  @IsArray()
  @ArrayMaxSize(maxRows)
  @ArrayUnique((item?: WarehouseSupplyQuantityDto) => item?.variantId)
  @ValidateNested({ each: true })
  @Type(() => WarehouseSupplyQuantityDto)
  items!: WarehouseSupplyQuantityDto[];

  @ApiPropertyOptional()
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsBoolean()
  close?: boolean;
}

export class AcceptWarehouseSupplyDto extends WarehouseSupplyRequestDto {
  @ApiProperty({
    type: [WarehouseSupplyQuantityDto],
    minItems: 1,
    maxItems: maxRows,
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(maxRows)
  @ArrayUnique((item?: WarehouseSupplyQuantityDto) => item?.variantId)
  @ValidateNested({ each: true })
  @Type(() => WarehouseSupplyQuantityDto)
  items!: WarehouseSupplyQuantityDto[];
}

export class HandoverWarehouseSupplyDto extends AcceptWarehouseSupplyDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  volunteerId!: string;
}

export class WarehouseSupplySkuDto {
  @ApiProperty({ format: 'uuid' })
  variantId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  sku!: string;
}

export class WarehouseSupplyPreviewLineDto extends WarehouseSupplySkuDto {
  @ApiProperty({ type: 'integer' })
  demand!: number;

  @ApiProperty({ type: 'integer' })
  volunteerHeld!: number;

  @ApiProperty({ type: 'integer' })
  legacyCovered!: number;

  @ApiProperty({ type: 'integer' })
  teamAvailable!: number;

  @ApiProperty({ type: 'integer' })
  incoming!: number;

  @ApiProperty({ type: 'integer' })
  required!: number;
}

class WarehouseSupplyReconciliationDto {
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  variantId!: string | null;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: 'integer', minimum: 1 })
  quantity!: number;
}

export class WarehouseSupplyPreviewDto {
  @ApiProperty({ format: 'date-time' })
  cutoff!: string;

  @ApiProperty({ type: 'integer' })
  orderCount!: number;

  @ApiProperty({ type: [String] })
  orderCodes!: string[];

  @ApiProperty({ type: [String] })
  invalidOrderCodes!: string[];

  @ApiProperty()
  version!: string;

  @ApiProperty({ type: [WarehouseSupplyPreviewLineDto] })
  lines!: WarehouseSupplyPreviewLineDto[];

  @ApiProperty({ type: [WarehouseSupplyReconciliationDto] })
  reconciliation!: WarehouseSupplyReconciliationDto[];
}

export class WarehouseSupplyPlanLineDto extends WarehouseSupplySkuDto {
  @ApiProperty({ type: 'integer' })
  ordered!: number;

  @ApiProperty({ type: 'integer' })
  received!: number;

  @ApiProperty({ type: 'integer' })
  accepted!: number;
}

export class WarehouseSupplyPlanDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ format: 'date-time' })
  cutoff!: string;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty()
  closed!: boolean;

  @ApiProperty({ type: [WarehouseSupplyPlanLineDto] })
  lines!: WarehouseSupplyPlanLineDto[];
}

export class WarehouseSupplyPlansDto {
  @ApiProperty({ type: [WarehouseSupplyPlanDto] })
  data!: WarehouseSupplyPlanDto[];
}

export class WarehouseSupplyStockLineDto extends WarehouseSupplySkuDto {
  @ApiProperty({ type: 'integer' })
  available!: number;
}

export class WarehouseSupplyStockDto {
  @ApiProperty({ type: [WarehouseSupplyStockLineDto] })
  data!: WarehouseSupplyStockLineDto[];
}

export class WarehouseSupplyCreatedDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;
}
