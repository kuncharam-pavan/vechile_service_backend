import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { createMechDto, MechanicQueryDto, updateMechDto } from './DTO/mechanic.dto.js';
import { MechanicsService } from './mechanics.service.js';

@Controller('mechanics')
export class MechanicsController {
  constructor(private readonly mechanicsService: MechanicsService) {}

  @RequirePermissions('staff.write')
  @Post()
  createMech(@CurrentUser() user: AuthUser, @Body() dto: createMechDto) {
    return this.mechanicsService.createMech(user, dto);
  }

  @RequirePermissions('staff.read')
  @Get()
  getAllMech(@Query() q: MechanicQueryDto) {
    return this.mechanicsService.getAllMech(q);
  }

  @RequirePermissions('staff.read')
  @Get(':id')
  getOneMech(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.mechanicsService.getOneMech(id, user);
  }

  @RequirePermissions('staff.write')
  @Patch(':id')
  updateMech(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: updateMechDto) {
    return this.mechanicsService.updateMech(user, id, dto);
  }

  @RequirePermissions('staff.write')
  @Delete(':id')
  deleteMech(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.mechanicsService.deleteMech(user, id);
  }
}
