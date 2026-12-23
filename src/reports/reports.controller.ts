import { Controller, Get, Query } from '@nestjs/common';
import { RequirePermissions } from '../common/decorators.js';
import { DateRangeQueryDto } from './DTO/range.dto.js';
import { ReportsService } from './reports.service.js';

@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @RequirePermissions('reports.view')
  @Get('summary')
  summary(@Query() q: DateRangeQueryDto) {
    return this.reports.summary(q.from, q.to);
  }
}
