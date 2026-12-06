import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../../auth/authenticated-user';
import { CurrentUser } from '../../auth/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import {
  OrderPreparationOrdersQueryDto,
  OrderPreparationOrdersResponseDto,
  OrderPreparationSummaryDto,
  OrderPreparationSummaryResponseDto,
} from './order-preparation.dto';
import { OrderPreparationService } from './order-preparation.service';

@ApiTags('Team – Order preparation')
@ApiBearerAuth('admin-jwt')
@Controller('team/warehouse/preparation')
@UseGuards(JwtAuthGuard)
export class OrderPreparationController {
  constructor(private readonly service: OrderPreparationService) {}

  @Get('orders')
  @ApiOkResponse({ type: OrderPreparationOrdersResponseDto })
  orders(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: OrderPreparationOrdersQueryDto,
  ) {
    return this.service.orders(user.id, query);
  }

  @Post('summary')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({
    type: OrderPreparationSummaryResponseDto,
    description: 'Read-only aggregation; no order, stock or payment changes.',
  })
  summary(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: OrderPreparationSummaryDto,
  ) {
    return this.service.summary(user.id, input);
  }
}
