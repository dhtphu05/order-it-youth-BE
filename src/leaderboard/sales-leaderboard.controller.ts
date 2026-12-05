import { Controller, Get, Header, Query, Req, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { Roles } from '../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import {
  SalesLeaderboardQueryDto,
  SalesLeaderboardResponseDto,
} from './sales-leaderboard.dto';
import {
  SalesLeaderboardService,
  type SalesLeaderboardAccess,
} from './sales-leaderboard.service';

type SalesLeaderboardRequest = Request & { user: SalesLeaderboardAccess };

@ApiTags('Sales leaderboard')
@ApiBearerAuth('admin-jwt')
@Controller('leaderboard')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'STAFF')
export class SalesLeaderboardController {
  constructor(private readonly leaderboard: SalesLeaderboardService) {}

  @Get('sales')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'View sales rankings in the scope allowed for the current account.',
  })
  @ApiOkResponse({ type: SalesLeaderboardResponseDto })
  @ApiResponse({
    status: 400,
    description: 'Invalid query or reversed date range.',
  })
  @ApiResponse({ status: 401, description: 'Authentication required.' })
  @ApiResponse({
    status: 403,
    description:
      'Account role or selected team is not allowed, or no eligible team exists.',
  })
  @ApiResponse({ status: 404, description: 'Team filter does not exist.' })
  getSalesLeaderboard(
    @Query() query: SalesLeaderboardQueryDto,
    @Req() request: SalesLeaderboardRequest,
  ) {
    const { id, role } = request.user;
    return this.leaderboard.getSalesLeaderboard(query, { id, role });
  }
}
