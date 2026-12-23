import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { CreatePurchaseDto, PurchaseQueryDto, UpdatePurchaseDto } from './DTO/purchase.dto.js';
import { PurchasesService } from './purchases.service.js';

@Controller('purchases')
export class PurchasesController {
  constructor(private readonly purchases: PurchasesService) {}

  @RequirePermissions('purchases.read')
  @Get()
  list(@Query() q: PurchaseQueryDto) {
    return this.purchases.list(q);
  }

  @RequirePermissions('purchases.read')
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.purchases.get(id);
  }

  @RequirePermissions('purchases.write')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePurchaseDto) {
    return this.purchases.create(user, dto);
  }

  @RequirePermissions('purchases.write')
  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePurchaseDto) {
    return this.purchases.update(user, id, dto);
  }

  @RequirePermissions('purchases.write')
  @HttpCode(200)
  @Post(':id/order')
  placeOrder(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.purchases.placeOrder(user, id);
  }

  @RequirePermissions('purchases.write')
  @HttpCode(200)
  @Post(':id/receive')
  receive(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.purchases.receive(user, id);
  }

  @RequirePermissions('purchases.write')
  @HttpCode(200)
  @Post(':id/cancel')
  cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.purchases.cancel(user, id);
  }
}
