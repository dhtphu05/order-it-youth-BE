import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBody,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { OrdersService } from './orders.service';
import { CheckoutOrderDto } from './dto/checkout-order.dto';
import { OrderResponseDto } from './dto/order-response.dto';
import { PaymentIntentResponseDto } from './dto/payment-intent-response.dto';
import { ErrorResponseDto } from '../common/dto/error-response.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';

@ApiTags('Orders')
@Controller('orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Post('checkout')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Tạo đơn và giao trách nhiệm cho nhân viên đang đăng nhập',
  })
  @ApiBody({ type: CheckoutOrderDto })
  @ApiResponse({
    status: 401,
    description: 'Cần đăng nhập để xác định người tạo và phụ trách đơn.',
    type: ErrorResponseDto,
  })
  @ApiResponse({
    status: 201,
    description: 'Order created successfully.',
    type: OrderResponseDto,
  })
  @ApiResponse({
    status: 409,
    description: 'IDEMPOTENCY_IN_PROGRESS or PRICE_CHANGED',
    type: ErrorResponseDto,
  })
  @ApiResponse({
    status: 400,
    description:
      'INVALID_VARIANT, INVALID_COMBO, NO_VALID_ITEMS, or other validation errors.',
    type: ErrorResponseDto,
  })
  checkout(
    @Body() dto: CheckoutOrderDto,
    @Req() req: { user: { id: string } },
  ) {
    return this.ordersService.checkout(dto, undefined, { userId: req.user.id });
  }

  @Get(':code/payment-intent')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Lấy thông tin thanh toán VietQR' })
  @ApiResponse({
    status: 200,
    description: 'Thông tin thanh toán hoặc trạng thái hiện tại của đơn hàng.',
    type: PaymentIntentResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'ORDER_NOT_FOUND',
    type: ErrorResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'ORDER_NOT_PAYABLE',
    type: ErrorResponseDto,
  })
  @ApiResponse({ status: 409, description: 'ORDER_CANCELLED', type: ErrorResponseDto })
  getPaymentIntent(@Param('code') code: string) {
    return this.ordersService.getPaymentIntent(code);
  }

  @Get(':code/payment-qr.png')
  @ApiOperation({
    summary: 'Tạo ảnh PNG VietQR từ số tiền và nội dung của đơn đã lưu',
  })
  @ApiOkResponse({
    content: { 'image/png': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiResponse({ status: 503, description: 'VIETQR_UNAVAILABLE', type: ErrorResponseDto })
  async getPaymentQr(@Param('code') code: string, @Res() response: Response) {
    const png = await this.ordersService.getPaymentQr(code);
    response.setHeader('Content-Type', 'image/png');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader(
      'Content-Disposition',
      `inline; filename="vietqr-${code.replace(/[^A-Za-z0-9-]/g, '')}.png"`,
    );
    response.send(png);
  }
}
