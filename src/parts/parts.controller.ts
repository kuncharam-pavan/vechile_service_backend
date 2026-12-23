import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { AdjustStockDto, CreatePartDto, GetPartsQueryDto, MovementQueryDto, UpdatePartDto } from './DTO/part.dto.js';
import { PartsService } from './parts.service.js';

@Controller('parts')
export class PartsController {
  constructor(private readonly partsService: PartsService) {}

  @RequirePermissions('inventory.write')
  @Post()
  createPart(@CurrentUser() user: AuthUser, @Body() dto: CreatePartDto) {
    return this.partsService.createPart(user, dto);
  }

  @RequirePermissions('inventory.read')
  @Get()
  getAllParts(@Query() query: GetPartsQueryDto) {
    return this.partsService.getAllParts(query);
  }

  // Static routes must be declared before ':id'.
  @RequirePermissions('inventory.read')
  @Get('categories')
  getCategories() {
    return this.partsService.getCategories();
  }

  @RequirePermissions('inventory.read')
  @Get('movements')
  listMovements(@Query() query: MovementQueryDto) {
    return this.partsService.listMovements(query);
  }

  @RequirePermissions('inventory.read')
  @Get(':id')
  getOnePart(@Param('id', ParseUUIDPipe) id: string) {
    return this.partsService.getOnePart(id);
  }

  @RequirePermissions('inventory.write')
  @Patch(':id')
  updatePart(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePartDto) {
    return this.partsService.updatePart(user, id, dto);
  }

  @RequirePermissions('inventory.write')
  @HttpCode(200)
  @Post(':id/adjust-stock')
  adjustStock(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AdjustStockDto) {
    return this.partsService.adjustStock(user, id, dto);
  }

  @RequirePermissions('inventory.write')
  @Delete(':id')
  deletePart(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.partsService.deletePart(user, id);
  }
}
