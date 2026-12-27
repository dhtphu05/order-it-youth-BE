import { Transform, Type } from 'class-transformer';
import {
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';

export const MIN_CAMPAIGN_DONATION = 5_000;
export const MAX_CAMPAIGN_DONATION = 2_147_483_647;
export const MAX_CAMPAIGN_TRANSFER_CONTENT_LENGTH = 95;
export const MAX_CAMPAIGN_STUDENT_EMAIL_LENGTH = 254;
const donorTypes = ['student', 'guest'] as const;
export const CAMPAIGN_DONATION_STATUSES = ['PENDING', 'CONFIRMED'] as const;
export const CAMPAIGN_STUDENT_ID_PATTERN = /^[A-Za-z0-9._-]{3,20}$/;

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

  @ApiPropertyOptional({
    format: 'email',
    maxLength: MAX_CAMPAIGN_STUDENT_EMAIL_LENGTH,
    description: 'Email for electronic certificate delivery to a student donor',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @ValidateIf(
    ({ donorType }: CreateCampaignDonationDto, value: unknown) =>
      donorType === 'student' && value !== undefined,
  )
  @IsEmail({}, { message: 'Email sinh viên không hợp lệ.' })
  @MaxLength(MAX_CAMPAIGN_STUDENT_EMAIL_LENGTH)
  studentEmail?: string;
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

export class CampaignDonationLedgerSearchDto extends CampaignDonationPaginationDto {
  @ApiProperty({
    description: 'Complete student ID or full name, matched case-insensitively',
    minLength: 2,
    maxLength: 120,
    example: 'Nguyễn Thị Lan',
  })
  @IsString()
  @MaxLength(120)
  @Matches(/^(?!.*[\p{Cc}\p{Cf}])(?=.*[\p{L}\p{N}])\s*\S.*\S\s*$/su, {
    message: 'Vui lòng nhập đầy đủ mã số sinh viên hoặc họ và tên hợp lệ.',
  })
  search!: string;
}

export class CampaignDonationsQueryDto extends CampaignDonationPaginationDto {
  @ApiPropertyOptional({ enum: CAMPAIGN_DONATION_STATUSES })
  @IsOptional()
  @IsIn(CAMPAIGN_DONATION_STATUSES)
  status?: (typeof CAMPAIGN_DONATION_STATUSES)[number];

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  @Matches(/^[^\p{Cc}]*$/u)
  search?: string;
}

export class CampaignDonationExportQueryDto extends PickType(
  CampaignDonationsQueryDto,
  ['status'] as const,
) {}

export const hasBankEvidence = ({
  amount,
  transferCode,
  bankTransactionRef,
}: ConfirmCampaignDonationDto) =>
  amount !== undefined ||
  transferCode !== undefined ||
  bankTransactionRef !== undefined;

export class ConfirmCampaignDonationDto {
  @ApiPropertyOptional({
    type: String,
    format: 'date',
    deprecated: true,
    description:
      'Legacy input, accepted for compatibility. The response date comes from the donation request.',
    example: '2027-01-17',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsString()
  @Length(10, 10)
  @Matches(/^(?!0000)\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  transferDate?: string;

  @ApiPropertyOptional({
    minimum: MIN_CAMPAIGN_DONATION,
    maximum: MAX_CAMPAIGN_DONATION,
  })
  @ValidateIf(hasBankEvidence)
  @IsInt()
  @Min(MIN_CAMPAIGN_DONATION)
  @Max(MAX_CAMPAIGN_DONATION)
  amount?: number;

  @ApiPropertyOptional({
    description:
      'Exact memo from the bank statement, matched to transferContent when present or transferCode otherwise',
    example: '123456789_27T1_NguyenVanAn_UngHoXTN2027',
    maxLength: MAX_CAMPAIGN_TRANSFER_CONTENT_LENGTH,
  })
  @ValidateIf(hasBankEvidence)
  @IsString()
  @MaxLength(MAX_CAMPAIGN_TRANSFER_CONTENT_LENGTH)
  transferCode?: string;

  @ApiPropertyOptional({ maxLength: 120 })
  @ValidateIf(hasBankEvidence)
  @IsString()
  @MaxLength(120)
  bankTransactionRef?: string;
}
