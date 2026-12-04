import {
  Body,
  CanActivate,
  Controller,
  Delete,
  ExecutionContext,
  Injectable,
  Param,
  ParseUUIDPipe,
  Post,
  Get,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Roles } from '../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { ErrorResponseDto } from '../common/dto/error-response.dto';
import { PublicSalesService } from './public-sales.service';
import {
  IssuedSaleCodeDto,
  PublicSaleCheckoutDto,
  PublicSaleCheckoutResponseDto,
  RevokedSaleCodeDto,
  RotateSaleCodeDto,
  SaleCredentialListDto,
} from './public-sales.dto';

@Injectable()
export class SaleCodeAttemptGuard implements CanActivate {
  constructor(private readonly sales: PublicSalesService) {}
  async canActivate(context: ExecutionContext) {
    const http = context.switchToHttp();
    const request = http.getRequest();
    try {
      await this.sales.consumeAttempt(
        request.ip ?? request.socket?.remoteAddress ?? 'unknown',
      );
      return true;
    } catch (error) {
      if (error.getStatus?.() === 429)
        http.getResponse().setHeader('Retry-After', '60');
      throw error;
    }
  }
}

@ApiTags('Public sales')
@Controller('public/sales')
export class PublicSalesController {
  constructor(private readonly sales: PublicSalesService) {}
  @Post('checkout')
  @UseGuards(SaleCodeAttemptGuard)
  @ApiOperation({
    summary: 'Tạo đơn gây quỹ bằng mã TNV, không cần đăng nhập.',
  })
  @ApiCreatedResponse({ type: PublicSaleCheckoutResponseDto })
  @ApiResponse({
    status: 400,
    type: ErrorResponseDto,
    description: 'Dữ liệu không hợp lệ, INVALID_VARIANT hoặc INVALID_COMBO.',
  })
  @ApiResponse({
    status: 403,
    type: ErrorResponseDto,
    description:
      'SALE_CODE_INVALID: sai mã, thu hồi, xóa thành viên hoặc đội không hoạt động.',
  })
  @ApiResponse({
    status: 409,
    type: ErrorResponseDto,
    description: 'PRICE_CHANGED, OUT_OF_STOCK hoặc IDEMPOTENCY_CONFLICT.',
  })
  @ApiResponse({
    status: 429,
    type: ErrorResponseDto,
    description:
      'TOO_MANY_REQUESTS: tối đa 20 lượt/phút/IP, kể cả dữ liệu không hợp lệ.',
  })
  @ApiResponse({
    status: 503,
    type: ErrorResponseDto,
    description:
      'SALE_CODE_NOT_CONFIGURED, CHECKOUT_BUSY hoặc thiếu cấu hình nhận tiền.',
  })
  checkout(@Body() dto: PublicSaleCheckoutDto) {
    return this.sales.checkout(dto);
  }
}

@ApiTags('Admin – Sale credentials')
@ApiBearerAuth('admin-jwt')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
@Controller('admin/sale-credentials')
export class SaleCredentialsController {
  constructor(private readonly sales: PublicSalesService) {}
  @Get()
  @ApiOkResponse({ type: SaleCredentialListDto })
  list() {
    return this.sales.listCredentials();
  }

  @Post(':memberId/rotate')
  @ApiCreatedResponse({ type: IssuedSaleCodeDto })
  @ApiResponse({
    status: 403,
    description: 'TEAM_INACTIVE',
    type: ErrorResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'TEAM_MEMBER_NOT_FOUND',
    type: ErrorResponseDto,
  })
  @ApiResponse({
    status: 409,
    description: 'SALE_CODE_TAKEN. Sinh mã khác rồi thử lại.',
    type: ErrorResponseDto,
  })
  @ApiResponse({
    status: 503,
    description: 'SALE_CODE_NOT_CONFIGURED hoặc SALE_CODE_RETRY',
    type: ErrorResponseDto,
  })
  rotate(
    @Param('memberId', ParseUUIDPipe) id: string,
    @Body() body: RotateSaleCodeDto,
  ) {
    return this.sales.rotate(id, body.seller_code);
  }

  @Delete(':memberId')
  @ApiOkResponse({ type: RevokedSaleCodeDto })
  revoke(@Param('memberId', ParseUUIDPipe) id: string) {
    return this.sales.revoke(id);
  }
}
