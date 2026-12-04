import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module';
import {
  PublicSalesController,
  SaleCodeAttemptGuard,
  SaleCredentialsController,
} from './public-sales.controller';
import { PublicSalesService } from './public-sales.service';

@Module({
  imports: [OrdersModule],
  controllers: [PublicSalesController, SaleCredentialsController],
  providers: [PublicSalesService, SaleCodeAttemptGuard],
})
export class PublicSalesModule {}
