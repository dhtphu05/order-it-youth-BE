import { ApiProperty } from '@nestjs/swagger';

export class SaleCredentialDto {
  @ApiProperty({ format: 'uuid' })
  member_id: string;

  @ApiProperty({ format: 'uuid' })
  user_id: string;

  @ApiProperty()
  seller_name: string;

  @ApiProperty({ format: 'uuid' })
  team_id: string;

  @ApiProperty()
  team_name: string;

  @ApiProperty()
  team_active: boolean;

  @ApiProperty({ enum: ['NOT_ISSUED', 'ACTIVE', 'REVOKED'] })
  status: 'NOT_ISSUED' | 'ACTIVE' | 'REVOKED';

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  updated_at: string | null;
}

export class SaleCredentialListDto {
  @ApiProperty({ type: () => [SaleCredentialDto] })
  data: SaleCredentialDto[];

  @ApiProperty({ type: 'integer', minimum: 0 })
  total: number;
}

export class IssuedSaleCodeDto {
  @ApiProperty({ format: 'uuid' })
  member_id: string;

  @ApiProperty({
    minLength: 5,
    maxLength: 5,
    pattern: '^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$',
  })
  code: string;

  @ApiProperty({ enum: ['ACTIVE'] })
  status: 'ACTIVE';
}

export class RevokedSaleCodeDto {
  @ApiProperty({ format: 'uuid' })
  member_id: string;

  @ApiProperty({ enum: ['REVOKED'] })
  status: 'REVOKED';
}
