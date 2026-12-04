import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBody,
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

@ApiTags('Orders')
@Controller('orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Post('checkout')
  @ApiOperation({ summary: 'Khởi tạo checkout công khai' })
  @ApiBody({ type: CheckoutOrderDto })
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
  checkout(@Body() dto: CheckoutOrderDto) {
    return this.ordersService.checkout(dto);
  }

  @Get(':code/payment-intent')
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
    description:
      'ORDER_NOT_PAYABLE (đơn cũ với trạng thái thanh toán không phù hợp).',
    type: ErrorResponseDto,
  })
  getPaymentIntent(@Param('code') code: string) {
    return this.ordersService.getPaymentIntent(code);
  }

  @Get(':code/payment-qr.png')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "sandbox; default-src 'none'")
  @ApiOperation({
    summary:
      'Tải ảnh QR thật từ dữ liệu đơn TNV đã lưu, không xác nhận thanh toán.',
  })
  @ApiResponse({
    status: 200,
    content: {
      'image/png': { schema: { type: 'string', format: 'binary' } },
      'image/svg+xml': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiResponse({
    status: 400,
    type: ErrorResponseDto,
    description: 'ORDER_NOT_PAYABLE',
  })
  @ApiResponse({
    status: 404,
    type: ErrorResponseDto,
    description: 'ORDER_NOT_FOUND',
  })
  @ApiResponse({
    status: 409,
    type: ErrorResponseDto,
    description: 'ORDER_CANCELLED',
  })
  @ApiResponse({
    status: 502,
    type: ErrorResponseDto,
    description: 'QR_UNAVAILABLE: thử tải lại, không tạo thêm đơn.',
  })
  async getPaymentQr(@Param('code') code: string) {
    const result = await this.ordersService.getPaymentQr(code);
    return new StreamableFile(result.image, {
      type: result.contentType,
      disposition: `attachment; filename="QR-${code.replace(/[^a-zA-Z0-9-]/g, '')}.${result.extension}"`,
    });
  }
}
