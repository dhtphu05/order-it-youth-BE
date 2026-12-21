import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import {
  CAMPAIGN_DONATION_STATUSES,
  MAX_CAMPAIGN_STUDENT_EMAIL_LENGTH,
  MAX_CAMPAIGN_TRANSFER_CONTENT_LENGTH,
} from './campaign-donations.dto';

export class CampaignDonationConfigDto {
  @ApiProperty()
  enabled!: boolean;

  @ApiProperty({ example: 5000 })
  minAmount!: number;

  @ApiProperty({
    description:
      'Whether this API can save student certificate email addresses',
    example: true,
  })
  studentEmailSupported!: boolean;
}

export class CampaignDonationStatusDto {
  @ApiProperty({ description: 'Unique internal donation reference' })
  transferCode!: string;

  @ApiPropertyOptional({
    description:
      'Exact bank memo for a new student receipt. Otherwise use transferCode.',
    maxLength: MAX_CAMPAIGN_TRANSFER_CONTENT_LENGTH,
  })
  transferContent?: string;

  @ApiProperty({ description: 'Amount in VND', type: 'integer' })
  amount!: number;

  @ApiProperty({ enum: CAMPAIGN_DONATION_STATUSES })
  status!: (typeof CAMPAIGN_DONATION_STATUSES)[number];
}

class CampaignDonationReceiverDto {
  @ApiProperty()
  bankName!: string;

  @ApiProperty()
  accountNumber!: string;

  @ApiProperty()
  accountName!: string;
}

export class CampaignDonationReceiptDto extends CampaignDonationStatusDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'HTTPS image URL or base64 PNG data URL' })
  qrUrl!: string;

  @ApiProperty({ type: CampaignDonationReceiverDto })
  recipient!: CampaignDonationReceiverDto;

  @ApiProperty({ description: 'Private bearer token for this receipt only' })
  statusToken!: string;
}

export class AdminCampaignDonationDto extends OmitType(
  CampaignDonationStatusDto,
  ['transferContent'] as const,
) {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    maxLength: MAX_CAMPAIGN_TRANSFER_CONTENT_LENGTH,
  })
  transferContent!: string | null;

  @ApiProperty({ enum: ['student', 'guest'] })
  donorType!: 'student' | 'guest';

  @ApiProperty({ type: String, nullable: true })
  fullName!: string | null;

  @ApiProperty({ type: String, nullable: true })
  studentId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  studentClass!: string | null;

  @ApiProperty({
    type: String,
    format: 'email',
    maxLength: MAX_CAMPAIGN_STUDENT_EMAIL_LENGTH,
    nullable: true,
    description: 'Email for electronic certificate delivery to a student donor',
  })
  studentEmail!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  confirmedAt!: string | null;

  @ApiProperty({
    type: String,
    format: 'date',
    description: 'Donation request creation date in Vietnam local time',
  })
  transferDate!: string;

  @ApiProperty({ type: String, nullable: true })
  bankTransactionRef!: string | null;
}

class CampaignDonationPageMetaDto {
  @ApiProperty({ type: 'integer' })
  page!: number;

  @ApiProperty({ type: 'integer' })
  limit!: number;

  @ApiProperty({ type: 'integer' })
  total!: number;

  @ApiProperty({ type: 'integer' })
  pages!: number;
}

class AdminCampaignDonationSummaryDto {
  @ApiProperty({ type: 'integer' })
  totalCount!: number;

  @ApiProperty({ type: 'integer' })
  confirmedCount!: number;

  @ApiProperty({ type: 'integer', description: 'Confirmed amount in VND' })
  confirmedAmount!: number;

  @ApiProperty({ type: 'integer' })
  pendingCount!: number;

  @ApiProperty({ type: 'integer', description: 'Pending amount in VND' })
  pendingAmount!: number;
}

export class AdminCampaignDonationListDto {
  @ApiProperty({ type: [AdminCampaignDonationDto] })
  data!: AdminCampaignDonationDto[];

  @ApiProperty({ type: CampaignDonationPageMetaDto })
  meta!: CampaignDonationPageMetaDto;

  @ApiProperty({
    type: AdminCampaignDonationSummaryDto,
    description:
      'Campaign totals excluding deleted donations, regardless of filters or page',
  })
  summary!: AdminCampaignDonationSummaryDto;
}

class CampaignDonationLedgerRowDto {
  @ApiProperty({
    format: 'date',
    description: 'Vietnam-local confirmation date',
  })
  confirmedDate!: string;

  @ApiProperty({ type: 'integer' })
  amount!: number;

  @ApiProperty({
    type: String,
    format: 'date',
    description: 'Donation request creation date in Vietnam local time',
  })
  transferDate!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Masked donor label when available',
    example: '*** Lan',
  })
  donorDisplayName!: string | null;
}

class CampaignDonationLedgerMetaDto extends CampaignDonationPageMetaDto {
  @ApiProperty({ type: 'integer' })
  totalAmount!: number;
}

export class CampaignDonationLedgerDto {
  @ApiProperty({ type: [CampaignDonationLedgerRowDto] })
  data!: CampaignDonationLedgerRowDto[];

  @ApiProperty({ type: CampaignDonationLedgerMetaDto })
  meta!: CampaignDonationLedgerMetaDto;
}

class CampaignDonationLedgerSearchRowDto extends CampaignDonationLedgerRowDto {
  @ApiProperty({ format: 'date-time', description: 'Confirmation time in UTC' })
  confirmedAt!: string;
}

export class CampaignDonationLedgerSearchResultDto {
  @ApiProperty({ type: [CampaignDonationLedgerSearchRowDto] })
  data!: CampaignDonationLedgerSearchRowDto[];

  @ApiProperty({ type: CampaignDonationLedgerMetaDto })
  meta!: CampaignDonationLedgerMetaDto;
}
