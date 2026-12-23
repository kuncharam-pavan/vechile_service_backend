import { Module } from '@nestjs/common';
import { PartUsageController } from './part-usage.controller.js';
import { PartUsageService } from './part-usage.service.js';

@Module({
  controllers: [PartUsageController],
  providers: [PartUsageService],
})
export class PartUsageModule {}
