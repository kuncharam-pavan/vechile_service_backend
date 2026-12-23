import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { CreateTaxRateDto, TaxRateQueryDto, UpdateTaxRateDto } from './DTO/tax-rate.dto.js';
import { TaxRatesService } from './tax-rates.service.js';

@Controller('tax-rates')
export class TaxRatesController {
  constructor(private readonly taxRates: TaxRatesService) {}

  @RequirePermissions('billing.read')
  @Get()
  list(@Query() q: TaxRateQueryDto) {
    return this.taxRates.list(q);
  }

  @RequirePermissions('pricing.write')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateTaxRateDto) {
    return this.taxRates.create(user, dto);
  }

  @RequirePermissions('pricing.write')
  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTaxRateDto) {
    return this.taxRates.update(user, id, dto);
  }

  @RequirePermissions('pricing.write')
  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.taxRates.remove(user, id);
  }
}
