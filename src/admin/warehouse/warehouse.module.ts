import { Module } from '@nestjs/common';
import {
  AdminTeamWarehouseController,
  TeamWarehouseController,
} from './team-warehouse-controller';
import { TeamWarehouseCommands } from './team-warehouse-commands.service';
import { TeamWarehouseReadService } from './team-warehouse-read.service';
import { WarehouseController } from './warehouse.controller';
import { WarehouseService } from './warehouse.service';

@Module({
  controllers: [
    WarehouseController,
    AdminTeamWarehouseController,
    TeamWarehouseController,
  ],
  providers: [
    WarehouseService,
    TeamWarehouseReadService,
    TeamWarehouseCommands,
  ],
  exports: [TeamWarehouseCommands],
})
export class WarehouseModule {}
