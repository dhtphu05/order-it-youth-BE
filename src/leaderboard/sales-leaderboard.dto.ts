import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsISO8601, IsOptional, IsUUID } from 'class-validator';

export class SalesLeaderboardQueryDto {
  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description: 'Inclusive lower bound on order creation time (ISO 8601).',
  })
  @IsOptional()
  @IsISO8601({ strict: true, strictSeparator: true })
  from?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description: 'Inclusive upper bound on order creation time (ISO 8601).',
  })
  @IsOptional()
  @IsISO8601({ strict: true, strictSeparator: true })
  to?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description:
      'ADMIN may filter any team. STAFF must select one eligible own team; defaults to its first team by code.',
  })
  @IsOptional()
  @IsUUID()
  teamId?: string;

  @ApiPropertyOptional({
    type: Boolean,
    default: true,
    description:
      'Include demo orders identified by DEMO- codes or payment payload demo/batch markers.',
  })
  @Transform(({ value }: { value: unknown }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean()
  includeDemo?: boolean = true;
}

export class SalesLeaderboardPeriodDto {
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  from: string | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  to: string | null;

  @ApiProperty({ enum: ['created_at'] })
  dateBasis: 'created_at';
}

export class SalesLeaderboardFiltersDto {
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  teamId: string | null;

  @ApiProperty({ type: Boolean })
  includeDemo: boolean;
}

export class SalesLeaderboardSummaryDto {
  @ApiProperty({ type: Number, minimum: 0 })
  revenueVnd: number;

  @ApiProperty({ type: Number, minimum: 0 })
  paidOrders: number;

  @ApiProperty({ type: Number, minimum: 0 })
  demoPaidOrders: number;

  @ApiProperty({ type: Number, minimum: 0 })
  volunteerCount: number;

  @ApiProperty({ type: Number, minimum: 0 })
  teamCount: number;

  @ApiProperty({ type: Number, minimum: 0 })
  unattributedPaidOrders: number;

  @ApiProperty({ type: Number, minimum: 0 })
  unattributedRevenueVnd: number;

  @ApiProperty({ type: Number, minimum: 0 })
  unassignedTeamPaidOrders: number;

  @ApiProperty({ type: Number, minimum: 0 })
  unassignedTeamRevenueVnd: number;
}

export class SalesLeaderboardVolunteerTeamDto {
  @ApiProperty({ type: String, format: 'uuid' })
  id: string;

  @ApiProperty()
  code: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  isActive: boolean;

  @ApiProperty()
  isCurrentMember: boolean;

  @ApiProperty({ type: Number, minimum: 0 })
  revenueVnd: number;

  @ApiProperty({ type: Number, minimum: 0 })
  paidOrders: number;
}

export class SalesLeaderboardVolunteerDto {
  @ApiProperty({ type: String, format: 'uuid' })
  userId: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ type: Number, minimum: 1, nullable: true })
  rank: number | null;

  @ApiProperty({ type: Number, minimum: 0 })
  revenueVnd: number;

  @ApiProperty({ type: Number, minimum: 0 })
  paidOrders: number;

  @ApiProperty({ type: Number, minimum: 0 })
  demoPaidOrders: number;

  @ApiProperty({ type: () => [SalesLeaderboardVolunteerTeamDto] })
  teams: SalesLeaderboardVolunteerTeamDto[];
}

export class SalesLeaderboardTeamDto {
  @ApiProperty({ type: String, format: 'uuid' })
  id: string;

  @ApiProperty()
  code: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  isActive: boolean;

  @ApiProperty({ type: Number, minimum: 1, nullable: true })
  rank: number | null;

  @ApiProperty({ type: Number, minimum: 0 })
  revenueVnd: number;

  @ApiProperty({ type: Number, minimum: 0 })
  paidOrders: number;

  @ApiProperty({ type: Number, minimum: 0 })
  demoPaidOrders: number;

  @ApiProperty({ type: Number, minimum: 0 })
  volunteerCount: number;
}

export class SalesLeaderboardScopeDto {
  @ApiProperty({ enum: ['campaign', 'team'] })
  kind: 'campaign' | 'team';

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  teamId: string | null;
}

export class SalesLeaderboardAvailableTeamDto {
  @ApiProperty({ type: String, format: 'uuid' })
  id: string;

  @ApiProperty()
  code: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  isActive: boolean;
}

export class SalesLeaderboardResponseDto {
  @ApiProperty({ type: () => SalesLeaderboardScopeDto })
  scope: SalesLeaderboardScopeDto;

  @ApiProperty({ type: () => [SalesLeaderboardAvailableTeamDto] })
  availableTeams: SalesLeaderboardAvailableTeamDto[];

  @ApiProperty({ type: () => SalesLeaderboardPeriodDto })
  period: SalesLeaderboardPeriodDto;

  @ApiProperty({ type: () => SalesLeaderboardFiltersDto })
  filters: SalesLeaderboardFiltersDto;

  @ApiProperty({ type: () => SalesLeaderboardSummaryDto })
  summary: SalesLeaderboardSummaryDto;

  @ApiProperty({ type: () => [SalesLeaderboardVolunteerDto] })
  volunteers: SalesLeaderboardVolunteerDto[];

  @ApiProperty({ type: () => [SalesLeaderboardTeamDto] })
  teams: SalesLeaderboardTeamDto[];
}
