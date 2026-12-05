import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { TeamGuard } from 'src/auth/team.guard';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { CurrentUser } from '../auth/current-user.decorator';
import { TeamConfirmPaymentDto, TeamOrderPaymentService } from './team-order-payment.service';
import { TeamOrdersService } from './team-orders.service';
import { TeamOrderListQueryDto } from './dto/team-order-list-query.dto';

@Controller('team/orders')
@UseGuards(JwtAuthGuard, TeamGuard)
export class TeamOrdersController {
  constructor(
    private readonly teamOrdersService: TeamOrdersService,
    private readonly paymentService: TeamOrderPaymentService,
  ) {}

  @Post(':code/confirm-payment')
  confirmPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('code') code: string,
    @Body() input: TeamConfirmPaymentDto,
  ) {
    return this.paymentService.confirm(user.id, code, input);
  }

  @Get()
  async listOrders(@Req() req, @Query() query: TeamOrderListQueryDto) {
    const { teamIds, rolesByTeam, isAdmin } = req.teamContext;

    const filteredTeamIds = isAdmin
      ? teamIds
      : teamIds.filter((id) => ['STAFF', 'MANAGER'].includes(rolesByTeam[id]));

    return this.teamOrdersService.listOrdersForTeams(
      filteredTeamIds,
      query,
      isAdmin,
    );
  }

  @Get(':code')
  async getOrder(@Req() req, @Param('code') code: string) {
    const { teamIds, rolesByTeam, isAdmin } = req.teamContext;

    const filteredTeamIds = isAdmin
      ? teamIds
      : teamIds.filter((id) => ['STAFF', 'MANAGER'].includes(rolesByTeam[id]));

    return this.teamOrdersService.getOrderForTeams(
      filteredTeamIds,
      code,
      isAdmin,
    );
  }

  @Delete(':code')
  async deleteOrder(@Req() req, @Param('code') code: string) {
    const { teamIds, rolesByTeam, isAdmin } = req.teamContext;

    const filteredTeamIds = isAdmin
      ? teamIds
      : teamIds.filter((id) => rolesByTeam[id] === 'STAFF');

    return this.teamOrdersService.deleteOrder(filteredTeamIds, code, isAdmin);
  }
}
