import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { CancelInvoiceDto, GenerateInvoiceDto, InvoiceQueryDto, UpdateInvoiceDto } from './DTO/invoice.dto.js';
import { InvoicesService } from './invoices.service.js';

@Controller('invoices')
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @RequirePermissions('billing.read')
  @Get()
  list(@Query() q: InvoiceQueryDto) {
    return this.invoices.list(q);
  }

  @RequirePermissions('billing.write')
  @Post('generate')
  generate(@CurrentUser() user: AuthUser, @Body() dto: GenerateInvoiceDto) {
    return this.invoices.generate(user, dto);
  }

  @RequirePermissions('billing.read')
  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.findOne(id);
  }

  @RequirePermissions('billing.write')
  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateInvoiceDto) {
    return this.invoices.update(user, id, dto);
  }

  @RequirePermissions('billing.write')
  @HttpCode(200)
  @Post(':id/issue')
  issue(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.issue(user, id);
  }

  @RequirePermissions('billing.write')
  @HttpCode(200)
  @Post(':id/cancel')
  cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelInvoiceDto) {
    return this.invoices.cancel(user, id, dto);
  }
}
