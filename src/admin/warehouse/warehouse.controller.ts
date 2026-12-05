import {
  Controller,
  ConflictException,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/decorators/roles.decorator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { WarehouseCandidatesQueryDto } from './warehouse.dto';
import { WarehouseService } from './warehouse.service';

@ApiTags('Admin – Warehouse')
@ApiBearerAuth('admin-jwt')
@Controller('admin/warehouse')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
export class WarehouseController {
  constructor(private readonly warehouse: WarehouseService) {}

  @Get('candidates')
  candidates(@Query() query: WarehouseCandidatesQueryDto) {
    return this.warehouse.candidates(query);
  }

  @Get('batches')
  batches(@Query() query: PaginationQueryDto) {
    return this.warehouse.batches(query);
  }

  @Post('batches')
  create() {
    throw new ConflictException('Hãy chốt đợt từ màn Bàn giao kho qua trưởng nhóm.');
  }

  @Get('batches/:id')
  batch(@Param('id', ParseUUIDPipe) id: string) {
    return this.warehouse.batch(id);
  }

  @Patch('batches/:id/orders')
  updateOrders() {
    throw new ConflictException('Chuyển đơn chưa giao sang đợt của trưởng nhóm để tiếp tục.');
  }
}
