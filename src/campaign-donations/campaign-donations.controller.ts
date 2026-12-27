import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { Roles } from '../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { donationExcelContentType } from './campaign-donations-excel';
import {
  CampaignDonationExportQueryDto,
  CampaignDonationLedgerSearchDto,
  CampaignDonationPaginationDto,
  CampaignDonationsQueryDto,
  ConfirmCampaignDonationDto,
  CreateCampaignDonationDto,
  hasBankEvidence,
} from './campaign-donations.dto';
import { CampaignDonationsRateLimitGuard } from './campaign-donations-rate-limit.guard';
import {
  AdminCampaignDonationDto,
  AdminCampaignDonationListDto,
  CampaignDonationConfigDto,
  CampaignDonationLedgerDto,
  CampaignDonationLedgerSearchResultDto,
  CampaignDonationReceiptDto,
  CampaignDonationStatusDto,
} from './campaign-donations.responses';
import { CampaignDonationsService } from './campaign-donations.service';

@ApiTags('Campaign 2027 – Donations')
@Controller('campaigns/2027/donations')
@UseGuards(CampaignDonationsRateLimitGuard)
export class CampaignDonationsController {
  constructor(private readonly donations: CampaignDonationsService) {}

  @Get('config')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: CampaignDonationConfigDto })
  @ApiOperation({
    summary: 'Check whether the 2027 campaign accepts donations',
  })
  getConfig() {
    return this.donations.getConfig();
  }

  @Get('ledger')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: CampaignDonationLedgerDto })
  @ApiOperation({
    summary: 'List confirmed 2027 donations with masked donor names',
    description: 'Defaults to page 1 with 10 donations per page.',
  })
  getLedger(@Query() query: CampaignDonationPaginationDto) {
    return this.donations.getLedger(query);
  }

  @Post('ledger/search')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: CampaignDonationLedgerSearchResultDto })
  @ApiBadRequestResponse({ description: 'Invalid search or pagination' })
  @ApiTooManyRequestsResponse({ description: 'Rate limit exceeded' })
  @ApiOperation({
    summary: 'Search confirmed 2027 donations by full name or student ID',
    description:
      'Matches the complete name or student ID, ignoring case. Returns the request date and a masked donor label when available.',
  })
  searchLedger(@Body() body: CampaignDonationLedgerSearchDto) {
    return this.donations.searchLedger(body);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  @ApiCreatedResponse({ type: CampaignDonationReceiptDto })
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
  @ApiBearerAuth('campaign-donation-receipt')
  @ApiOkResponse({ type: CampaignDonationStatusDto })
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
  @ApiOkResponse({ type: AdminCampaignDonationListDto })
  @ApiOperation({ summary: 'List 2027 donations for reconciliation' })
  list(@Query() query: CampaignDonationsQueryDto) {
    return this.donations.list(query);
  }

  @Get('export.xlsx')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Export all active 2027 donations by optional status',
  })
  @ApiProduces(donationExcelContentType)
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async exportDonations(@Query() query: CampaignDonationExportQueryDto) {
    return new StreamableFile(await this.donations.exportDonations(query), {
      type: donationExcelContentType,
      disposition: 'attachment; filename="ung-ho-2027.xlsx"',
    });
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiBody({ required: false, type: ConfirmCampaignDonationDto })
  @ApiOkResponse({ type: AdminCampaignDonationDto })
  @ApiOperation({
    summary: 'Confirm a transfer verified by a campaign administrator',
    description:
      'Confirm manually or send the three bank statement fields for an exact match. The transfer date is derived from the donation request.',
  })
  confirm(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: ConfirmCampaignDonationDto,
    @Req() request: Request & { user?: { id?: string } },
  ) {
    const evidence = body ?? {};
    const rawBody: unknown = request.body;
    if (
      !hasBankEvidence(evidence) &&
      rawBody !== undefined &&
      (rawBody === null ||
        typeof rawBody !== 'object' ||
        Array.isArray(rawBody) ||
        Object.keys(rawBody).some((key) => key !== 'transferDate'))
    ) {
      throw new BadRequestException('Dữ liệu xác nhận thủ công không hợp lệ.');
    }
    return this.donations.confirm(id, evidence, request.user?.id);
  }

  @Delete(':id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiNoContentResponse()
  @ApiOperation({
    summary: 'Remove a donation from the campaign and public ledger',
  })
  async remove(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Req() request: Request & { user?: { id?: string } },
  ) {
    await this.donations.remove(id, request.user?.id);
  }
}
