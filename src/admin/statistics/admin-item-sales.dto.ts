import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsUUID, Matches } from 'class-validator';

export const itemSalesCalendarDate = /^\d{4}-\d{2}-\d{2}$/;
const calendarDateOrTimestamp =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2}))?$/;

export class AdminItemSalesQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  teamId?: string;

  @ApiPropertyOptional({
    type: String,
    description:
      'Inclusive ISO 8601 creation timestamp with an offset and millisecond precision, or a Vietnam calendar date (YYYY-MM-DD) paired with a date-only to.',
  })
  @IsOptional()
  @Matches(calendarDateOrTimestamp, {
    message:
      'Mốc bắt đầu phải là ngày YYYY-MM-DD hoặc ngày giờ ISO 8601 có múi giờ.',
  })
  @IsDateString({ strict: true }, { message: 'Mốc bắt đầu không hợp lệ.' })
  from?: string;

  @ApiPropertyOptional({
    type: String,
    description:
      'Inclusive ISO 8601 creation timestamp with an offset and millisecond precision, or a Vietnam calendar date (YYYY-MM-DD) paired with a date-only from.',
  })
  @IsOptional()
  @Matches(calendarDateOrTimestamp, {
    message:
      'Mốc kết thúc phải là ngày YYYY-MM-DD hoặc ngày giờ ISO 8601 có múi giờ.',
  })
  @IsDateString({ strict: true }, { message: 'Mốc kết thúc không hợp lệ.' })
  to?: string;
}
