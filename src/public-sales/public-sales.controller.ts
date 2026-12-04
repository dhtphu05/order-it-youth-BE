import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiCreatedResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PublicSaleDto } from './dto/public-sale.dto';
import { PublicSaleResponseDto } from './dto/public-sale-response.dto';
import { PublicSalesRateLimitGuard } from './public-sales-rate-limit.guard';
import { PublicSalesService } from './public-sales.service';

@ApiTags('Public volunteer sales')
@Controller('public/sales')
export class PublicSalesController {
  constructor(private readonly service: PublicSalesService) {}

  @Post('checkout')
  @UseGuards(PublicSalesRateLimitGuard)
  @ApiCreatedResponse({ type: PublicSaleResponseDto })
  @ApiOperation({
    summary: 'TNV tạo đơn bằng mã bán hàng, không cần đăng nhập',
  })
  checkout(@Body() dto: PublicSaleDto) {
    return this.service.checkout(dto);
  }
}
