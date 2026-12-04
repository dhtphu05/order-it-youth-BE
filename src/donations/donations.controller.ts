import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
  Delete,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import { DonationsService } from './donations.service';
import { CreateDonationDto } from './dto/create-donation.dto';
import { ApiBearerAuth } from '@nestjs/swagger';
import { Roles } from '../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { AdminDonationQueryDto } from './dto/admin-donation-query.dto';

@Controller('donations')
export class DonationsController {
  constructor(private readonly donationsService: DonationsService) { }

  @Post()
  create(@Body() dto: CreateDonationDto) {
    return this.donationsService.create(dto);
  }

  @Get()
  search(
    @Query('mssv') mssv?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('has_class') has_class?: string,
  ) {
    return this.donationsService.findAllPublic({
      mssv,
      page,
      limit,
      has_class,
    });
  }
  @Get(':id/certificate')
  async downloadCertificate(
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const fs = require('fs');
    const path = require('path');
    const { NotFoundException } = require('@nestjs/common');

    // Path to the pre-generated certificate
    const certPath = path.join(process.cwd(), 'public', 'certificates', `certificate-${id}.png`);

    if (!fs.existsSync(certPath)) {
      throw new NotFoundException('Certificate not found or not generated yet.');
    }

    const file = fs.createReadStream(certPath);

    res.set({
      'Content-Type': 'image/png',
      'Content-Disposition': `attachment; filename="certificate-${id}.png"`,
    });

    return new StreamableFile(file);
  }
}

@Controller('admin/donations')
@ApiBearerAuth('admin-jwt')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
export class AdminDonationsController {
  constructor(private readonly donationsService: DonationsService) { }

  @Get()
  findAll(@Query() query: AdminDonationQueryDto) {
    return this.donationsService.findAll(query);
  }

  @Post(':id/confirm')
  confirm(@Param('id', ParseUUIDPipe) id: string) {
    return this.donationsService.confirm(id);
  }

  @Delete(':id')
  delete(@Param('id', ParseUUIDPipe) id: string) {
    return this.donationsService.delete(id);
  }
}

@Controller('payments')
export class PaymentsWebhookController {
  // Stub for PayOS Webhook
  @Post('payos/webhook')
  handlePayOSWebhook(@Body() body: any) {
    console.log('PayOS Webhook received:', body);
    return { success: true };
  }
}
