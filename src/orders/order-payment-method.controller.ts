import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import {
  ChangeOrderPaymentMethodDto,
  OrderPaymentMethodResponseDto,
} from './order-payment-method.dto';
import { OrderPaymentMethodService } from './order-payment-method.service';

@ApiTags('Orders')
@ApiBearerAuth('admin-jwt')
@Controller('orders')
@UseGuards(JwtAuthGuard)
export class OrderPaymentMethodController {
  constructor(private readonly methods: OrderPaymentMethodService) {}

  @Get(':code/payment-method')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: OrderPaymentMethodResponseDto })
  get(@CurrentUser() user: AuthenticatedUser, @Param('code') code: string) {
    return this.methods.get(user.id, code);
  }

  @Patch(':code/payment-method')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: OrderPaymentMethodResponseDto })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('code') code: string,
    @Body() input: ChangeOrderPaymentMethodDto,
  ) {
    return this.methods.update(user.id, code, input);
  }
}
