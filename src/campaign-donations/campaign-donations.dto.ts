import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export const MIN_CAMPAIGN_DONATION = 5_000;
export const MAX_CAMPAIGN_DONATION = 2_147_483_647;
const donorTypes = ['student', 'guest'] as const;
const donationStatuses = ['PENDING', 'CONFIRMED'] as const;

export class CreateCampaignDonationDto {
  @ApiProperty({ enum: donorTypes })
  @IsIn(donorTypes)
  donorType!: (typeof donorTypes)[number];

  @ApiProperty({
    minimum: MIN_CAMPAIGN_DONATION,
    maximum: MAX_CAMPAIGN_DONATION,
  })
  @IsInt()
  @Min(MIN_CAMPAIGN_DONATION)
  @Max(MAX_CAMPAIGN_DONATION)
  amount!: number;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  @Matches(/^[^\p{Cc}]*$/u)
  fullName?: string;

  @ApiPropertyOptional({ maxLength: 20 })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  studentId?: string;

  @ApiPropertyOptional({ maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  @Matches(/^[^\p{Cc}]*$/u)
  studentClass?: string;
}

export class CampaignDonationPaginationDto {
  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 10_000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class CampaignDonationsQueryDto extends CampaignDonationPaginationDto {
  @ApiPropertyOptional({ enum: donationStatuses })
  @IsOptional()
  @IsIn(donationStatuses)
  status?: (typeof donationStatuses)[number];

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  @Matches(/^[^\p{Cc}]*$/u)
  search?: string;
}

export class ConfirmCampaignDonationDto {
  @ApiProperty({
    minimum: MIN_CAMPAIGN_DONATION,
    maximum: MAX_CAMPAIGN_DONATION,
  })
  @IsInt()
  @Min(MIN_CAMPAIGN_DONATION)
  @Max(MAX_CAMPAIGN_DONATION)
  amount!: number;

  @ApiProperty({ example: 'XTN27A1B2C3D4E5F67890' })
  @IsString()
  @MaxLength(64)
  transferCode!: string;

  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MaxLength(120)
  bankTransactionRef!: string;
}
