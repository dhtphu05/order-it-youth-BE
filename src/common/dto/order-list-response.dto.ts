import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class OrderListResponseDto {
  @ApiProperty({ type: Number, minimum: 0, description: 'Number of orders matching all filters, before pagination.' })
  total: number;

  @ApiProperty({ type: Number, nullable: true, minimum: 0, description: 'Sum of order grand totals in VND across the entire authorized filtered result. Zero for an empty result; null when legacy warehouse rows have no linked order amount. This is order value, independent of whether payment was collected.' })
  totalAmountVnd: number | null;

  @ApiProperty({ type: [Object], description: 'Current page of orders. Row shape is unchanged for each list endpoint.' })
  data: Record<string, unknown>[];

  @ApiPropertyOptional({ type: Number, minimum: 1 })
  page?: number;

  @ApiPropertyOptional({ type: Number, minimum: 1 })
  limit?: number;
}
