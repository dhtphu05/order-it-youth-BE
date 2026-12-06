import { shipment_status } from '@prisma/client';
import { Transform } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Min,
} from 'class-validator';

export class TeamUnassignedShipmentsQueryDto {
  @ApiPropertyOptional({ enum: ['CASH', 'TRANSFER'] })
  @IsOptional()
  @IsIn(['CASH', 'TRANSFER'])
  paymentMethod?: 'CASH' | 'TRANSFER';

  @IsOptional()
  @IsInt()
  @Min(1)
  @Transform(({ value }) => (value ? Number(value) : 1))
  page?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Transform(({ value }) => (value ? Number(value) : 20))
  limit?: number;

  @IsOptional()
  @IsEnum(shipment_status)
  status?: shipment_status;

  @IsOptional()
  @IsString()
  q?: string;
}

export class TeamMyShipmentsQueryDto {
  @ApiPropertyOptional({ enum: ['CASH', 'TRANSFER'] })
  @IsOptional()
  @IsIn(['CASH', 'TRANSFER'])
  paymentMethod?: 'CASH' | 'TRANSFER';

  @IsOptional()
  @IsString()
  q?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Transform(({ value }) => (value ? Number(value) : 1))
  page?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Transform(({ value }) => (value ? Number(value) : 20))
  limit?: number;

  @IsOptional()
  @IsEnum(shipment_status)
  status?: shipment_status;
}

export class TeamAssignOrderDto {
  @IsUUID()
  assigneeUserId: string;

  @IsOptional()
  @IsDate()
  @Transform(({ value }) => (value ? new Date(value) : undefined))
  pickupEta?: Date;
}

export class TeamStartDeliveryDto {
  @IsOptional()
  @IsDate()
  @Transform(({ value }) => (value ? new Date(value) : undefined))
  pickupEta?: Date;
}

export class TeamMarkFailedDto {
  @IsString()
  @IsNotEmpty()
  reason: string;
}
