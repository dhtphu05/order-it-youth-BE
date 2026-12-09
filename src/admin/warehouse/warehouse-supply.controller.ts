import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthenticatedUser } from '../../auth/authenticated-user';
import { CurrentUser } from '../../auth/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import {
  TeamWarehouseScopeDto,
  WarehouseDeliveryResultDto,
} from './team-warehouse-dto';
import {
  AcceptWarehouseSupplyDto,
  CreateWarehouseSupplyPlanDto,
  HandoverWarehouseSupplyDto,
  ReceiveWarehouseSupplyDto,
  WarehouseSupplyCreatedDto,
  WarehouseSupplyCutoffDto,
  WarehouseSupplyPlansDto,
  WarehouseSupplyPreviewDto,
  WarehouseSupplyScopeDto,
  WarehouseSupplyStockDto,
  WarehouseSupplyVolunteerDto,
} from './warehouse-supply-dto';
import { WarehouseSupplyService } from './warehouse-supply.service';

@ApiTags('Admin – Warehouse supply')
@ApiBearerAuth('admin-jwt')
@Controller('admin/warehouse/supply')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
export class AdminWarehouseSupplyController {
  constructor(private readonly supply: WarehouseSupplyService) {}

  @Get('preview')
  @ApiOkResponse({ type: WarehouseSupplyPreviewDto })
  preview(@Query() input: WarehouseSupplyCutoffDto) {
    return this.supply.preview(input);
  }

  @Get('plans')
  @ApiOkResponse({ type: WarehouseSupplyPlansDto })
  plans(@Query() input: WarehouseSupplyScopeDto) {
    return this.supply.plans(input);
  }

  @Post('plans')
  @ApiCreatedResponse({ type: WarehouseSupplyCreatedDto })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: CreateWarehouseSupplyPlanDto,
  ) {
    return this.supply.create(user.id, input);
  }

  @Post('plans/:id/receive')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: WarehouseDeliveryResultDto })
  receive(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: ReceiveWarehouseSupplyDto,
  ) {
    return this.supply.receive(user.id, id, input);
  }
}

@ApiTags('Team – Warehouse supply')
@ApiBearerAuth('admin-jwt')
@Controller('team/warehouse/supply')
@UseGuards(JwtAuthGuard)
export class TeamWarehouseSupplyController {
  constructor(private readonly supply: WarehouseSupplyService) {}

  @Get('plans')
  @ApiOkResponse({ type: WarehouseSupplyPlansDto })
  plans(
    @CurrentUser() user: AuthenticatedUser,
    @Query() { teamId }: TeamWarehouseScopeDto,
  ) {
    return this.supply.teamPlans(user.id, teamId);
  }

  @Post('plans/:id/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: WarehouseDeliveryResultDto })
  accept(
    @CurrentUser() user: AuthenticatedUser,
    @Query() { teamId }: TeamWarehouseScopeDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: AcceptWarehouseSupplyDto,
  ) {
    return this.supply.accept(user.id, teamId, id, input);
  }

  @Get('stock')
  @ApiOkResponse({ type: WarehouseSupplyStockDto })
  stock(
    @CurrentUser() user: AuthenticatedUser,
    @Query() { teamId }: TeamWarehouseScopeDto,
  ) {
    return this.supply.stock(user.id, teamId);
  }

  @Post('handover')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: WarehouseDeliveryResultDto })
  handover(
    @CurrentUser() user: AuthenticatedUser,
    @Query() { teamId }: TeamWarehouseScopeDto,
    @Body() input: HandoverWarehouseSupplyDto,
  ) {
    return this.supply.handover(user.id, teamId, input);
  }

  @Get('volunteer-stock')
  @ApiOkResponse({ type: WarehouseSupplyStockDto })
  volunteerStock(
    @CurrentUser() user: AuthenticatedUser,
    @Query() { teamId, volunteerId }: WarehouseSupplyVolunteerDto,
  ) {
    return this.supply.volunteerStock(user.id, teamId, volunteerId);
  }

  @Post('return')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: WarehouseDeliveryResultDto })
  returnStock(
    @CurrentUser() user: AuthenticatedUser,
    @Query() { teamId }: TeamWarehouseScopeDto,
    @Body() input: HandoverWarehouseSupplyDto,
  ) {
    return this.supply.returnStock(user.id, teamId, input);
  }
}
