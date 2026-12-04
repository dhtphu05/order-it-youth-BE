import { Module } from '@nestjs/common';
import { OrdersService } from './orders.service';
import { OrdersController } from './orders.controller';
import { VietQrProvider } from '../payments/providers/vietqr.provider';

@Module({
  controllers: [OrdersController],
  providers: [OrdersService, VietQrProvider],
  exports: [OrdersService],
})
export class OrdersModule {}
