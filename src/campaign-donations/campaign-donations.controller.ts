import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { Roles } from '../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import {
  CampaignDonationPaginationDto,
  CampaignDonationsQueryDto,
  ConfirmCampaignDonationDto,
  CreateCampaignDonationDto,
} from './campaign-donations.dto';
import { CampaignDonationsRateLimitGuard } from './campaign-donations-rate-limit.guard';
import { CampaignDonationsService } from './campaign-donations.service';

@ApiTags('Campaign 2027 – Donations')
@Controller('campaigns/2027/donations')
@UseGuards(CampaignDonationsRateLimitGuard)
export class CampaignDonationsController {
  constructor(private readonly donations: CampaignDonationsService) {}

  @Get('config')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Check whether the 2027 campaign accepts donations',
  })
  getConfig() {
    return this.donations.getConfig();
  }

  @Get('ledger')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List confirmed 2027 donations anonymously',
    description: 'Defaults to page 1 with 10 donations per page.',
  })
  getLedger(@Query() query: CampaignDonationPaginationDto) {
    return this.donations.getLedger(query);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'UUID v4 kept for retries of this request',
  })
  @ApiOperation({
    summary: 'Create a pending 2027 donation and generate VietQR details',
  })
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: CreateCampaignDonationDto,
  ) {
    return this.donations.create(key, body);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiHeader({
    name: 'Authorization',
    required: true,
    description: 'Bearer <private receipt status token>',
  })
  @ApiOperation({
    summary: 'Read the payment status using the private receipt token',
  })
  getStatus(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Headers('authorization') authorization: string | undefined,
  ) {
    return this.donations.getStatus(id, authorization);
  }
}

@ApiTags('Admin – Campaign 2027 Donations')
@ApiBearerAuth('admin-jwt')
@Controller('admin/campaigns/2027/donations')
@UseGuards(JwtAuthGuard, RolesGuard, CampaignDonationsRateLimitGuard)
@Roles('ADMIN')
export class AdminCampaignDonationsController {
  constructor(private readonly donations: CampaignDonationsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List 2027 donations for reconciliation' })
  list(@Query() query: CampaignDonationsQueryDto) {
    return this.donations.list(query);
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Confirm an exact transfer verified by a campaign administrator',
  })
  confirm(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: ConfirmCampaignDonationDto,
    @Req() request: Request & { user?: { id?: string } },
  ) {
    return this.donations.confirm(id, body, request.user?.id);
  }
}
