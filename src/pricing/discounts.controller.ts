import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { CreateDiscountDto, DiscountQueryDto, UpdateDiscountDto, ValidateDiscountQueryDto } from './DTO/discount.dto.js';
import { DiscountsService } from './discounts.service.js';

@Controller('discounts')
export class DiscountsController {
  constructor(private readonly discounts: DiscountsService) {}

  @RequirePermissions('billing.read')
  @Get()
  list(@Query() q: DiscountQueryDto) {
    return this.discounts.list(q);
  }

  @RequirePermissions('billing.read')
  @Get('validate')
  validate(@Query() q: ValidateDiscountQueryDto) {
    return this.discounts.validate(q.code, q.amount);
  }

  @RequirePermissions('pricing.write')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateDiscountDto) {
    return this.discounts.create(user, dto);
  }

  @RequirePermissions('pricing.write')
  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateDiscountDto) {
    return this.discounts.update(user, id, dto);
  }

  @RequirePermissions('pricing.write')
  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.discounts.remove(user, id);
  }
}
