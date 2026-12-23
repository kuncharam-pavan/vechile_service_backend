import { Global, Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { ActivityService, NumberingService, SettingsReader } from './common.services.js';
import { StockService } from './stock.service.js';
import { NotificationProvider, NotificationsService } from '../notifications/notifications.service.js';

/** Shared, stateless services available to every feature module. */
@Global()
@Module({
  imports: [PrismaModule],
  providers: [NumberingService, ActivityService, SettingsReader, StockService, NotificationProvider, NotificationsService],
  exports: [
    PrismaModule,
    NumberingService,
    ActivityService,
    SettingsReader,
    StockService,
    NotificationProvider,
    NotificationsService,
  ],
})
export class CommonModule {}
