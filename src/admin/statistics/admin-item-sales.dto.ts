import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsUUID, Matches } from 'class-validator';

const calendarDate = /^\d{4}-\d{2}-\d{2}$/;

export class AdminItemSalesQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  teamId?: string;

  @ApiPropertyOptional({ type: String, format: 'date' })
  @IsOptional()
  @Matches(calendarDate, { message: 'Ngày bắt đầu phải có dạng YYYY-MM-DD.' })
  @IsDateString({ strict: true }, { message: 'Ngày bắt đầu không hợp lệ.' })
  from?: string;

  @ApiPropertyOptional({ type: String, format: 'date' })
  @IsOptional()
  @Matches(calendarDate, { message: 'Ngày kết thúc phải có dạng YYYY-MM-DD.' })
  @IsDateString({ strict: true }, { message: 'Ngày kết thúc không hợp lệ.' })
  to?: string;
}
