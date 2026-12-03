import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module';
import { SaleCredentialsService } from './sale-credentials.service';
import { PublicSalesService } from './public-sales.service';
import { PublicSalesController } from './public-sales.controller';
import { AdminSaleCredentialsController } from './admin-sale-credentials.controller';
import { PublicSalesRateLimitGuard } from './public-sales-rate-limit.guard';

@Module({
  imports: [OrdersModule],
  controllers: [PublicSalesController, AdminSaleCredentialsController],
  providers: [
    SaleCredentialsService,
    PublicSalesService,
    PublicSalesRateLimitGuard,
  ],
})
export class PublicSalesModule {}
