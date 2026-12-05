import { warehouse_handover_status } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';

function trimText({ value }: { value: unknown }) {
  return typeof value === 'string' ? value.trim() : value;
}

export class WarehouseCandidatesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  @Transform(trimText)
  q?: string;
}

export class CreateWarehouseBatchDto {
  @ApiProperty({ maxLength: 120 })
  @Transform(trimText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @ApiProperty({ type: [String], maxItems: 200, minItems: 1 })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  orderIds!: string[];
}

export class UpdateWarehouseOrdersDto {
  @ApiProperty({ type: [String], maxItems: 200, minItems: 1 })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  rowIds!: string[];

  @ApiProperty({ enum: warehouse_handover_status })
  @IsEnum(warehouse_handover_status)
  status!: warehouse_handover_status;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @Transform(trimText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  recipientName?: string;
}
