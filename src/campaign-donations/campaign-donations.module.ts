import { Module } from '@nestjs/common';
import {
  AdminCampaignDonationsController,
  CampaignDonationsController,
} from './campaign-donations.controller';
import { CampaignDonationsRateLimitGuard } from './campaign-donations-rate-limit.guard';
import { CampaignDonationsService } from './campaign-donations.service';

@Module({
  controllers: [CampaignDonationsController, AdminCampaignDonationsController],
  providers: [CampaignDonationsService, CampaignDonationsRateLimitGuard],
})
export class CampaignDonationsModule {}
