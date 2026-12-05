import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SalesLeaderboardController } from './sales-leaderboard.controller';
import { SalesLeaderboardService } from './sales-leaderboard.service';

@Module({
  imports: [PrismaModule],
  controllers: [SalesLeaderboardController],
  providers: [SalesLeaderboardService],
})
export class SalesLeaderboardModule {}
