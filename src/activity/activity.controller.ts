import { Controller, Get, Query } from '@nestjs/common';
import { RequirePermissions } from '../common/decorators.js';
import { ActivityQueryDto } from './DTO/activity.dto.js';
import { ActivityQueryService } from './activity.service.js';

@Controller('activity')
export class ActivityController {
  constructor(private readonly activity: ActivityQueryService) {}

  @RequirePermissions('users.manage')
  @Get()
  list(@Query() q: ActivityQueryDto) {
    return this.activity.list(q);
  }

  @RequirePermissions('users.manage')
  @Get('entities')
  entities() {
    return this.activity.entities();
  }
}
