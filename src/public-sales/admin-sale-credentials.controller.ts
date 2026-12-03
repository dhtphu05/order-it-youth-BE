import {
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { SaleCredentialsService } from './sale-credentials.service';

type AdminSaleRequest = Request & { user: { id?: string | null } };

@ApiTags('Admin sale credentials')
@ApiBearerAuth('admin-jwt')
@Controller('admin/sale-credentials')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
export class AdminSaleCredentialsController {
  constructor(private readonly service: SaleCredentialsService) {}

  @Get()
  list() {
    return this.service.list();
  }

  @Post(':memberId/rotate')
  rotate(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Req() request: AdminSaleRequest,
  ) {
    return this.service.rotate(memberId, request.user.id ?? null);
  }

  @Delete(':memberId')
  revoke(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Req() request: AdminSaleRequest,
  ) {
    return this.service.revoke(memberId, request.user.id ?? null);
  }
}
