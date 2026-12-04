import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, IsUUID } from 'class-validator';
import { JwtAuthGuard } from 'src/common/guards/jwt-auth.guard';
import { TeamGuard } from 'src/auth/team.guard';
import { TeamShipmentsService } from './team-shipments.service';

export class PublicAssignShipperDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  order_code: string;

  @ApiProperty()
  @IsUUID()
  @IsNotEmpty()
  shipper_id: string;
}

@ApiTags('public-shipments')
@Controller('public/shipments')
@UseGuards(JwtAuthGuard, TeamGuard)
export class PublicShipmentsController {
  constructor(private readonly teamShipmentsService: TeamShipmentsService) {}

  @Post('assign')
  @ApiOperation({
    summary: 'Chuyển người phụ trách (đường dẫn tương thích, yêu cầu đăng nhập)',
  })
  async assignShipper(@Req() req, @Body() dto: PublicAssignShipperDto) {
    return this.teamShipmentsService.publicAssignShipper(
      req.user,
      req.teamContext,
      dto.order_code,
      dto.shipper_id,
    );
  }
}
