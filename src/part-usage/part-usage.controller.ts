import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { CreatePartUsageDto, QueryPartUsageDto, UpdatePartUsageDto } from './DTO/part-usage.dto.js';
import { PartUsageService } from './part-usage.service.js';

@Controller('part-usage')
export class PartUsageController {
  constructor(private readonly partUsage: PartUsageService) {}

  @RequirePermissions('jobs.read')
  @Get()
  list(@CurrentUser() user: AuthUser, @Query() q: QueryPartUsageDto) {
    return this.partUsage.list(user, q);
  }

  @RequirePermissions('jobs.read')
  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.partUsage.get(user, id);
  }

  @RequirePermissions('jobs.progress')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePartUsageDto) {
    return this.partUsage.create(user, dto);
  }

  @RequirePermissions('jobs.progress')
  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePartUsageDto) {
    return this.partUsage.update(user, id, dto);
  }

  @RequirePermissions('jobs.progress')
  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.partUsage.remove(user, id);
  }
}
