import { Controller, Get, Header, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Roles } from '../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import {
  SalesLeaderboardQueryDto,
  SalesLeaderboardResponseDto,
} from './sales-leaderboard.dto';
import { SalesLeaderboardService } from './sales-leaderboard.service';

@ApiTags('Sales leaderboard')
@ApiBearerAuth('admin-jwt')
@Controller('leaderboard')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'STAFF')
export class SalesLeaderboardController {
  constructor(private readonly leaderboard: SalesLeaderboardService) {}

  @Get('sales')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'View global volunteer and team sales rankings.' })
  @ApiOkResponse({ type: SalesLeaderboardResponseDto })
  @ApiResponse({
    status: 400,
    description: 'Invalid query or reversed date range.',
  })
  @ApiResponse({ status: 401, description: 'Authentication required.' })
  @ApiResponse({ status: 403, description: 'Account role is not allowed.' })
  @ApiResponse({ status: 404, description: 'Team filter does not exist.' })
  getSalesLeaderboard(@Query() query: SalesLeaderboardQueryDto) {
    return this.leaderboard.getSalesLeaderboard(query);
  }
}
