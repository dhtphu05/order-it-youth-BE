import { ApiPropertyOptional } from '@nestjs/swagger';
import { DonationPaymentProvider, DonationPaymentStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

export class AdminDonationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  mssv?: string;

  @ApiPropertyOptional({ enum: DonationPaymentProvider })
  @IsOptional()
  @IsEnum(DonationPaymentProvider)
  provider?: DonationPaymentProvider;

  @ApiPropertyOptional({ enum: DonationPaymentStatus })
  @IsOptional()
  @IsEnum(DonationPaymentStatus)
  status?: DonationPaymentStatus;

  @ApiPropertyOptional({ example: '2026-12-04' })
  @IsOptional()
  @IsISO8601({ strict: true })
  startDate?: string;

  @ApiPropertyOptional({ example: '2026-12-04' })
  @IsOptional()
  @IsISO8601({ strict: true })
  endDate?: string;

  @ApiPropertyOptional({
    type: 'integer',
    minimum: 1,
    maximum: 10_000,
    default: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;

  @ApiPropertyOptional({
    type: 'integer',
    minimum: 1,
    maximum: 100,
    default: 20,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
