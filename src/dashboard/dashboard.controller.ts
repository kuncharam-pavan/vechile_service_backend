import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { DateRangeQueryDto } from '../reports/DTO/range.dto.js';
import { DashboardService } from './dashboard.service.js';

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @RequirePermissions('dashboard.view')
  @Get()
  summary(@CurrentUser() user: AuthUser, @Query() q: DateRangeQueryDto) {
    return this.dashboard.summary(user, q.from, q.to);
  }
}
