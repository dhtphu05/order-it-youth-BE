import {
  BadRequestException,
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
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../../auth/authenticated-user';
import { CurrentUser } from '../../auth/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import {
  AdminWarehouseBatchesQueryDto,
  AdminWarehousePreviewDto,
  AdminWarehouseStockOrdersQueryDto,
  AdminWarehouseStockQueryDto,
  CancelWarehouseBombDto,
  ConfirmWarehouseDeliveryDto,
  CreateTeamWarehouseBatchDto,
  DispatchTeamWarehouseBatchDto,
  HandoverTeamWarehouseBatchDto,
  RecoverWarehouseOrderDto,
  ReportWarehouseDeliveryFailureDto,
  ReportWarehousePaidRefusalDto,
  SettleWarehouseStockDto,
  TeamVolunteerHoldingsQueryDto,
  TeamWarehouseMineQueryDto,
  TeamWarehouseOrdersQueryDto,
  TeamWarehousePageDto,
  TeamWarehouseScopeDto,
  TeamWarehouseStockOrdersQueryDto,
  WarehouseCandidatesQueryDto,
  WarehouseDeliveryAttemptDto,
  WarehouseDeliveryResultDto,
} from './team-warehouse-dto';
import { TeamWarehouseCommands } from './team-warehouse-commands.service';
import { DeliveryHistoryDto } from './team-warehouse-delivery-history.dto';
import {
  VolunteerHoldingsDto,
  WarehouseBatchDetailDto,
  WarehouseOrderListDto,
} from './team-warehouse-read-response.dto';
import { TeamWarehouseReadService } from './team-warehouse-read.service';

@ApiTags('Admin – Team warehouse')
@ApiBearerAuth('admin-jwt')
@Controller('admin/warehouse/team-flow')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
export class AdminTeamWarehouseController {
  constructor(
    private readonly read: TeamWarehouseReadService,
    private readonly commands: TeamWarehouseCommands,
  ) {}

  @Get('options')
  options() {
    return this.read.options();
  }

  @Get('candidates')
  candidates(@Query() query: WarehouseCandidatesQueryDto) {
    return this.read.candidates(query);
  }

  @Get('candidates/volunteers')
  candidateVolunteers(@Query() { teamId }: TeamWarehouseScopeDto) {
    return this.read.candidateVolunteers(teamId);
  }

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  preview(@Body() input: AdminWarehousePreviewDto) {
    return this.read.preview(input);
  }

  @Get('batches')
  batches(@Query() query: AdminWarehouseBatchesQueryDto) {
    return this.read.batches(query);
  }

  @Post('batches')
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: CreateTeamWarehouseBatchDto,
  ) {
    if (input.orderIds && input.selection) {
      throw new BadRequestException('Chỉ gửi một cách chọn đơn cho đợt gom.');
    }
    return this.commands.create(user.id, input);
  }

  @Get('batches/:id')
  @ApiOkResponse({ type: WarehouseBatchDetailDto })
  batch(@Param('id', ParseUUIDPipe) id: string) {
    return this.read.batch(id);
  }

  @Post('batches/:id/dispatch')
  @HttpCode(HttpStatus.OK)
  dispatch(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: DispatchTeamWarehouseBatchDto,
  ) {
    return this.commands.adminDispatch(user.id, id, input);
  }

  @Get('stock')
  stock(@Query() query: AdminWarehouseStockQueryDto) {
    return this.read.stock(query);
  }

  @Get('stock/orders')
  stockOrders(@Query() query: AdminWarehouseStockOrdersQueryDto) {
    return this.read.heldOrders(query, query.leaderId);
  }

  @Get('orders/:id/delivery-history')
  @ApiOkResponse({ type: DeliveryHistoryDto })
  deliveryHistory(@Param('id', ParseUUIDPipe) id: string) {
    return this.read.deliveryHistory(id);
  }

  @Post('stock/settle')
  @HttpCode(HttpStatus.OK)
  settle(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: SettleWarehouseStockDto,
  ) {
    const { teamId, leaderId, ...settlement } = input;
    return this.commands.settle(user.id, teamId, leaderId, settlement);
  }
}

@ApiTags('Team – Warehouse')
@ApiBearerAuth('admin-jwt')
@Controller('team/warehouse')
@UseGuards(JwtAuthGuard)
export class TeamWarehouseController {
  constructor(
    private readonly read: TeamWarehouseReadService,
    private readonly commands: TeamWarehouseCommands,
  ) {}

  @Get('access')
  access(@CurrentUser() user: AuthenticatedUser) {
    return this.read.access(user.id);
  }

  @Get('batches')
  async batches(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: TeamWarehousePageDto,
  ) {
    await this.read.requireMembership(user.id, query.teamId, true);
    return this.read.batches({ ...query, leaderId: user.id });
  }

  @Get('batches/:id')
  @ApiOkResponse({ type: WarehouseBatchDetailDto })
  async batch(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() { teamId }: TeamWarehouseScopeDto,
  ) {
    await this.read.requireMembership(user.id, teamId, true);
    return this.read.batch(id, { teamId, leaderId: user.id });
  }

  @Get('orders')
  @ApiOkResponse({ type: WarehouseOrderListDto })
  async orders(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: TeamWarehouseOrdersQueryDto,
  ) {
    await this.read.requireMembership(user.id, query.teamId, true);
    return this.read.orders(query, user.id);
  }

  @Get('stock')
  async stock(
    @CurrentUser() user: AuthenticatedUser,
    @Query() { teamId }: TeamWarehouseScopeDto,
  ) {
    await this.read.requireMembership(user.id, teamId, true);
    return this.read.stock({ teamId, leaderId: user.id });
  }

  @Get('stock/orders')
  async stockOrders(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: TeamWarehouseStockOrdersQueryDto,
  ) {
    await this.read.requireMembership(user.id, query.teamId, true);
    return this.read.heldOrders(query, user.id);
  }

  @Get('members')
  async members(
    @CurrentUser() user: AuthenticatedUser,
    @Query() { teamId }: TeamWarehouseScopeDto,
  ) {
    await this.read.requireMembership(user.id, teamId, true);
    return this.read.members(teamId);
  }

  @Post('batches/:id/handover')
  @HttpCode(HttpStatus.OK)
  handover(
    @CurrentUser() user: AuthenticatedUser,
    @Query() { teamId }: TeamWarehouseScopeDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: HandoverTeamWarehouseBatchDto,
  ) {
    return this.commands.handover(user.id, teamId, id, input);
  }

  @Post('orders/:id/bomb')
  @HttpCode(HttpStatus.OK)
  bomb(
    @CurrentUser() user: AuthenticatedUser,
    @Query() { teamId }: TeamWarehouseScopeDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: CancelWarehouseBombDto,
  ) {
    return this.commands.cancelBomb(user.id, teamId, id, input);
  }

  @Post('orders/:id/report-refusal')
  @HttpCode(HttpStatus.OK)
  reportRefusal(
    @CurrentUser() user: AuthenticatedUser,
    @Query() { teamId }: TeamWarehouseScopeDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: ReportWarehousePaidRefusalDto,
  ) {
    return this.commands.reportPaidRefusal(
      user.id,
      teamId,
      id,
      input.reason,
      input.expectedUpdatedAt,
    );
  }

  @Post('orders/:id/recover')
  @HttpCode(HttpStatus.OK)
  recover(
    @CurrentUser() user: AuthenticatedUser,
    @Query() { teamId }: TeamWarehouseScopeDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: RecoverWarehouseOrderDto,
  ) {
    return this.commands.recover(user.id, teamId, id, input);
  }

  @Get('mine')
  @ApiOkResponse({ type: WarehouseOrderListDto })
  async mine(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: TeamWarehouseMineQueryDto,
  ) {
    await this.read.requireMembership(user.id, query.teamId);
    return this.read.mine(query, user.id);
  }

  @Get('volunteer-holdings')
  @ApiOkResponse({ type: VolunteerHoldingsDto })
  volunteerHoldings(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: TeamVolunteerHoldingsQueryDto,
  ) {
    return this.read.volunteerHoldings(user.id, query);
  }

  @Get('orders/:id/delivery-history')
  @ApiOkResponse({ type: DeliveryHistoryDto })
  deliveryHistory(
    @CurrentUser() user: AuthenticatedUser,
    @Query() { teamId }: TeamWarehouseScopeDto,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.read.deliveryHistory(id, { teamId, actorId: user.id });
  }

  @Post('orders/:id/delivered')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: WarehouseDeliveryResultDto })
  delivered(
    @CurrentUser() user: AuthenticatedUser,
    @Query() { teamId }: TeamWarehouseScopeDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input?: ConfirmWarehouseDeliveryDto,
  ) {
    return this.commands.delivered(
      user.id,
      teamId,
      id,
      input?.expectedDeliveryAttempts,
      input?.allowUnrecordedHandover,
    );
  }

  @Post('orders/:id/delivery-failed')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: WarehouseDeliveryResultDto })
  reportDeliveryFailure(
    @CurrentUser() user: AuthenticatedUser,
    @Query() { teamId }: TeamWarehouseScopeDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: ReportWarehouseDeliveryFailureDto,
  ) {
    return this.commands.reportDeliveryFailure(user.id, teamId, id, input);
  }

  @Post('orders/:id/retry-delivery')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: WarehouseDeliveryResultDto })
  retryDelivery(
    @CurrentUser() user: AuthenticatedUser,
    @Query() { teamId }: TeamWarehouseScopeDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() { expectedDeliveryAttempts }: WarehouseDeliveryAttemptDto,
  ) {
    return this.commands.retryDelivery(
      user.id,
      teamId,
      id,
      expectedDeliveryAttempts,
    );
  }
}
