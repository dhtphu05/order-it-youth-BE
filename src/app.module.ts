import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { HealthModule } from './health/health.module';
import { ProductsModule } from './products/products.module';
import { OrdersModule } from './orders/orders.module';
import { PaymentsModule } from './payments/payments.module';
import { BankTransactionsModule } from './bank-transactions/bank-transactions.module';
import { AdminProductsModule } from './admin/products/admin-products.module';
import { AdminCombosModule } from './admin/combos/admin-combos.module';
import { AdminOrdersModule } from './admin/orders/admin-orders.module';
import { WarehouseModule } from './admin/warehouse/warehouse.module';
import { AdminTeamsModule } from './admin/teams/admin-teams.module';
import { AdminUsersModule } from './admin/users/admin-users.module';
import { AdminStatisticsModule } from './admin/statistics/admin-statistics.module';
import { TeamModule } from './team/team.module';
import { AuthModule } from './auth/auth.module';
import { DonationsModule } from './donations/donations.module';
import { PublicSalesModule } from './public-sales/public-sales.module';
import { CampaignDonationsModule } from './campaign-donations/campaign-donations.module';
import { SalesLeaderboardModule } from './leaderboard/sales-leaderboard.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    AuthModule,
    HealthModule,
    ProductsModule,
    OrdersModule,
    PaymentsModule,
    BankTransactionsModule,
    AdminProductsModule,
    AdminCombosModule,
    AdminStatisticsModule,
    AdminOrdersModule,
    WarehouseModule,
    AdminTeamsModule,
    AdminUsersModule,
    AdminUsersModule,
    TeamModule,
    DonationsModule,
    PublicSalesModule,
    CampaignDonationsModule,
    SalesLeaderboardModule,
  ],
})
export class AppModule {}
