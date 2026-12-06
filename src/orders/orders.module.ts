import { Module } from '@nestjs/common';
import { OrdersService } from './orders.service';
import { OrdersController } from './orders.controller';
import { OrderPaymentMethodController } from './order-payment-method.controller';
import { OrderPaymentMethodService } from './order-payment-method.service';

@Module({
  controllers: [OrdersController, OrderPaymentMethodController],
  providers: [OrdersService, OrderPaymentMethodService],
  exports: [OrdersService],
})
export class OrdersModule {}
