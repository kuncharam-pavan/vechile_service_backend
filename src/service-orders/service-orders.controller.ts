import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import {
  AddLabourDto,
  assignMechanicDto,
  CancelOrderDto,
  createServiceOrderDto,
  QualityCheckDto,
  ServiceOrderQueryDto,
  updateServiceOrderDto,
  updateServiceStatusDto,
} from './DTO/service-order.dto.js';
import { ServiceOrdersService } from './service-orders.service.js';

@Controller('service-orders')
export class ServiceOrdersController {
  constructor(private readonly serviceOrdersService: ServiceOrdersService) {}

  @RequirePermissions('jobs.read')
  @Get()
  getAllOrders(@CurrentUser() user: AuthUser, @Query() q: ServiceOrderQueryDto) {
    return this.serviceOrdersService.getAllOrders(user, q);
  }

  // Declared before ':id' so "board" is not parsed as an id.
  @RequirePermissions('jobs.read')
  @Get('board')
  board(@CurrentUser() user: AuthUser) {
    return this.serviceOrdersService.board(user);
  }

  /** Walk-in check-in. */
  @RequirePermissions('jobs.write')
  @Post()
  createOrder(@CurrentUser() user: AuthUser, @Body() dto: createServiceOrderDto) {
    return this.serviceOrdersService.createOrder(user, dto);
  }

  @RequirePermissions('jobs.read')
  @Get(':id')
  getOneOrder(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.serviceOrdersService.getOneOrder(id, user);
  }

  // Technicians (jobs.progress) may update diagnosis/work notes on their own
  // jobs; every other field additionally requires jobs.write (checked in the service).
  @RequirePermissions('jobs.progress')
  @Patch(':id')
  updateOrder(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: updateServiceOrderDto,
  ) {
    return this.serviceOrdersService.updateOrder(user, id, dto);
  }

  @RequirePermissions('jobs.progress')
  @Patch(':id/status')
  updateStatus(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: updateServiceStatusDto,
  ) {
    return this.serviceOrdersService.updateStatus(user, id, dto);
  }

  @RequirePermissions('jobs.assign')
  @Patch(':id/assign')
  assignMechanic(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: assignMechanicDto,
  ) {
    return this.serviceOrdersService.assignMechanic(user, id, dto);
  }

  @RequirePermissions('jobs.progress')
  @Post(':id/labour')
  addLabour(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AddLabourDto) {
    return this.serviceOrdersService.addLabour(user, id, dto);
  }

  @RequirePermissions('jobs.progress')
  @Delete(':id/labour/:lineId')
  removeLabour(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lineId', ParseUUIDPipe) lineId: string,
  ) {
    return this.serviceOrdersService.removeLabour(user, id, lineId);
  }

  @RequirePermissions('jobs.qc')
  @HttpCode(200)
  @Post(':id/quality-check')
  qualityCheck(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: QualityCheckDto) {
    return this.serviceOrdersService.qualityCheck(user, id, dto);
  }

  @RequirePermissions('jobs.deliver')
  @HttpCode(200)
  @Post(':id/deliver')
  deliver(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.serviceOrdersService.deliver(user, id);
  }

  @RequirePermissions('jobs.write')
  @HttpCode(200)
  @Post(':id/cancel')
  cancelOrder(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelOrderDto) {
    return this.serviceOrdersService.cancelOrder(user, id, dto);
  }
}
