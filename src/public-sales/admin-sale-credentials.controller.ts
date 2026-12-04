import {
  Controller,
  Delete,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { SaleCredentialsService } from './sale-credentials.service';
import {
  IssuedSaleCodeDto,
  RevokedSaleCodeDto,
  SaleCredentialListDto,
} from './dto/sale-credential-response.dto';

type AdminSaleRequest = Request & { user: { id?: string | null } };

@ApiTags('Admin sale credentials')
@ApiBearerAuth('admin-jwt')
@Controller('admin/sale-credentials')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
export class AdminSaleCredentialsController {
  constructor(private readonly service: SaleCredentialsService) {}

  @Get()
  @ApiOkResponse({ type: SaleCredentialListDto })
  list() {
    return this.service.list();
  }

  @Post(':memberId/rotate')
  @Header('Cache-Control', 'no-store')
  @ApiCreatedResponse({ type: IssuedSaleCodeDto })
  rotate(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Req() request: AdminSaleRequest,
  ) {
    return this.service.rotate(memberId, request.user.id ?? null);
  }

  @Delete(':memberId')
  @ApiOkResponse({ type: RevokedSaleCodeDto })
  revoke(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Req() request: AdminSaleRequest,
  ) {
    return this.service.revoke(memberId, request.user.id ?? null);
  }
}
