import { Module } from '@nestjs/common';
import { ServiceRemindersController } from './service-reminders.controller.js';
import { ServiceRemindersService } from './service-reminders.service.js';

@Module({
  controllers: [ServiceRemindersController],
  providers: [ServiceRemindersService],
  exports: [ServiceRemindersService],
})
export class ServiceRemindersModule {}
