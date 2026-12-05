import { Module } from '@nestjs/common';
import { AdminOrdersController } from './admin-orders.controller';
import { AdminOrdersService } from './admin-orders.service';
import { WarehouseModule } from '../warehouse/warehouse.module';
import { OrdersModule } from '../../orders/orders.module';

@Module({
  imports: [OrdersModule, WarehouseModule],
  controllers: [AdminOrdersController],
  providers: [AdminOrdersService],
})
export class AdminOrdersModule {}
