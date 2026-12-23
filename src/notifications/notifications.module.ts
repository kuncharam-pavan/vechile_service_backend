import { Module } from '@nestjs/common';
import { NotificationsAdminService } from './notifications-admin.service.js';
import { NotificationsController } from './notifications.controller.js';

// NotificationsService and NotificationProvider are provided globally by
// CommonModule; this module only adds the staff-facing API on top of them.
@Module({
  controllers: [NotificationsController],
  providers: [NotificationsAdminService],
})
export class NotificationsModule {}
