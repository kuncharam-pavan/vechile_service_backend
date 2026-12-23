import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { createReminder, queryReminder, updateReminder } from './DTO/service-reminder.dto.js';
import { ServiceRemindersService } from './service-reminders.service.js';

@Controller('service-reminders')
export class ServiceRemindersController {
  constructor(private readonly serviceReminderService: ServiceRemindersService) {}

  @RequirePermissions('notifications.write')
  @Post()
  createReminder(@CurrentUser() user: AuthUser, @Body() dto: createReminder) {
    return this.serviceReminderService.createReminder(user, dto);
  }

  @RequirePermissions('notifications.read')
  @Get()
  getAllReminders(@Query() query: queryReminder) {
    return this.serviceReminderService.getAllReminders(query);
  }

  @RequirePermissions('notifications.read')
  @Get(':id')
  readReminder(@Param('id', ParseUUIDPipe) id: string) {
    return this.serviceReminderService.readReminder(id);
  }

  @RequirePermissions('notifications.write')
  @Patch(':id')
  updateReminder(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: updateReminder) {
    return this.serviceReminderService.updateReminder(user, id, dto);
  }

  @RequirePermissions('notifications.write')
  @HttpCode(200)
  @Post(':id/send')
  sendReminder(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.serviceReminderService.sendReminder(user, id);
  }

  @RequirePermissions('notifications.write')
  @Delete(':id')
  deleteReminder(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.serviceReminderService.deleteReminder(user, id);
  }
}
