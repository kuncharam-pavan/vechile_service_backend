import { Body, Controller, Get, Param, ParseUUIDPipe, Put, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { InspectionQueryDto, UpsertInspectionDto } from './DTO/inspection.dto.js';
import { InspectionsService } from './inspections.service.js';

@Controller('inspections')
export class InspectionsController {
  constructor(private readonly inspections: InspectionsService) {}

  @RequirePermissions('inspections.read')
  @Get()
  list(@CurrentUser() user: AuthUser, @Query() q: InspectionQueryDto) {
    return this.inspections.list(user, q);
  }

  // Static route before the parameterised ones.
  @RequirePermissions('inspections.read')
  @Get('checklist-template')
  checklistTemplate() {
    return this.inspections.checklistTemplate();
  }

  @RequirePermissions('inspections.read')
  @Get('service-order/:orderId')
  getForOrder(@CurrentUser() user: AuthUser, @Param('orderId', ParseUUIDPipe) orderId: string) {
    return this.inspections.getForOrder(user, orderId);
  }

  @RequirePermissions('inspections.write')
  @Put('service-order/:orderId')
  upsert(
    @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: UpsertInspectionDto,
  ) {
    return this.inspections.upsert(user, orderId, dto);
  }
}
