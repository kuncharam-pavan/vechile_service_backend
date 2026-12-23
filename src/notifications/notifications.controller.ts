import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { CreateNotificationDto, NotificationQueryDto } from './DTO/notification.dto.js';
import { NotificationsAdminService } from './notifications-admin.service.js';

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsAdminService) {}

  @RequirePermissions('notifications.read')
  @Get()
  list(@Query() q: NotificationQueryDto) {
    return this.notifications.list(q);
  }

  @RequirePermissions('notifications.write')
  @Post()
  send(@CurrentUser() user: AuthUser, @Body() dto: CreateNotificationDto) {
    return this.notifications.send(user, dto);
  }

  @RequirePermissions('notifications.write')
  @HttpCode(200)
  @Post(':id/resend')
  resend(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.notifications.resend(user, id);
  }
}
