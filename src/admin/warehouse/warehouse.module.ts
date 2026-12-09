import { Module } from '@nestjs/common';
import {
  AdminTeamWarehouseController,
  TeamWarehouseController,
} from './team-warehouse-controller';
import { TeamWarehouseCommands } from './team-warehouse-commands.service';
import { TeamWarehouseReadService } from './team-warehouse-read.service';
import { WarehouseController } from './warehouse.controller';
import { WarehouseService } from './warehouse.service';
import { OrderPreparationController } from './order-preparation.controller';
import { OrderPreparationService } from './order-preparation.service';
import { AdminWarehouseSupplyController, TeamWarehouseSupplyController } from './warehouse-supply.controller';
import { WarehouseSupplyService } from './warehouse-supply.service';

@Module({
  controllers: [
    WarehouseController,
    AdminTeamWarehouseController,
    TeamWarehouseController,
    OrderPreparationController,
    AdminWarehouseSupplyController,
    TeamWarehouseSupplyController,
  ],
  providers: [
    WarehouseService,
    TeamWarehouseReadService,
    TeamWarehouseCommands,
    OrderPreparationService,
    WarehouseSupplyService,
  ],
  exports: [TeamWarehouseCommands],
})
export class WarehouseModule {}
