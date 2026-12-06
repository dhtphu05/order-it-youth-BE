import { ApiProperty } from '@nestjs/swagger';

class DeliveryHistoryEventDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ enum: ['FAILED', 'RETRY', 'ESCALATED'] })
  kind: 'FAILED' | 'RETRY' | 'ESCALATED';

  @ApiProperty({ type: String, nullable: true })
  reason: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: string;

  @ApiProperty({ type: String, nullable: true })
  actorName: string | null;
}

export class DeliveryHistoryDto {
  @ApiProperty({ type: [DeliveryHistoryEventDto] })
  data: DeliveryHistoryEventDto[];
}
