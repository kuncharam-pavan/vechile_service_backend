import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { CustomersService } from './customers.service.js';
import { createDto, CustomerQueryDto, updateDto } from './DTO/customer.dto.js';

@Controller('customers')
export class CustomersController {
  constructor(private readonly customerService: CustomersService) {}

  @RequirePermissions('customers.write')
  @Post()
  createCustomer(@CurrentUser() user: AuthUser, @Body() dto: createDto) {
    return this.customerService.createCustomer(user, dto);
  }

  @RequirePermissions('customers.read')
  @Get()
  getAllCustomer(@Query() q: CustomerQueryDto) {
    return this.customerService.getAllCustomer(q);
  }

  @RequirePermissions('customers.read')
  @Get(':id')
  getOneCustomer(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.customerService.getOneCustomer(id, user);
  }

  @RequirePermissions('customers.write')
  @Patch(':id')
  updateCustomer(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: updateDto) {
    return this.customerService.updateCustomer(user, id, dto);
  }

  @RequirePermissions('customers.delete')
  @Delete(':id')
  deleteCustomer(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.customerService.deleteCustomer(user, id);
  }
}
