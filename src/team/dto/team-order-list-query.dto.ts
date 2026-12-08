import { fulfillment_type, payment_status } from '@prisma/client';
import { Transform } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';

export class TeamOrderListQueryDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Transform(({ value }) => (value ? Number(value) : 1))
  page?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Transform(({ value }) => (value ? Number(value) : 30))
  limit?: number;

  @IsOptional()
  @IsEnum(payment_status)
  paymentStatus?: payment_status;

  @ApiPropertyOptional({ enum: ['CASH', 'TRANSFER'] })
  @IsOptional()
  @IsIn(['CASH', 'TRANSFER'])
  paymentMethod?: 'CASH' | 'TRANSFER';

  @ApiPropertyOptional({ enum: ['DELIVERED'] })
  @IsOptional()
  @IsIn(['DELIVERED'])
  deliveryStatus?: 'DELIVERED';

  @IsOptional()
  @IsEnum(fulfillment_type)
  fulfillmentType?: fulfillment_type;

  @IsOptional()
  @IsString()
  q?: string;

  @IsOptional()
  @IsDate()
  @Transform(({ value }) => (value ? new Date(value) : undefined))
  from?: Date;

  @IsOptional()
  @IsDate()
  @Transform(({ value }) => (value ? new Date(value) : undefined))
  to?: Date;
}
