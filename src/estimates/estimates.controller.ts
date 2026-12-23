import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import {
  ApproveEstimateDto,
  CreateEstimateDto,
  EstimateQueryDto,
  RejectEstimateDto,
  UpdateEstimateDto,
} from './DTO/estimate.dto.js';
import { EstimatesService } from './estimates.service.js';

@Controller('estimates')
export class EstimatesController {
  constructor(private readonly estimates: EstimatesService) {}

  @RequirePermissions('estimates.read')
  @Get()
  list(@CurrentUser() user: AuthUser, @Query() q: EstimateQueryDto) {
    return this.estimates.list(user, q);
  }

  @RequirePermissions('estimates.read')
  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.estimates.get(user, id);
  }

  @RequirePermissions('estimates.write')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateEstimateDto) {
    return this.estimates.create(user, dto);
  }

  @RequirePermissions('estimates.write')
  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateEstimateDto) {
    return this.estimates.update(user, id, dto);
  }

  @RequirePermissions('estimates.write')
  @Post(':id/send')
  send(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.estimates.send(user, id);
  }

  @RequirePermissions('estimates.approve')
  @Post(':id/approve')
  approve(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ApproveEstimateDto) {
    return this.estimates.approve(user, id, dto);
  }

  @RequirePermissions('estimates.approve')
  @Post(':id/reject')
  reject(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectEstimateDto) {
    return this.estimates.reject(user, id, dto);
  }
}
