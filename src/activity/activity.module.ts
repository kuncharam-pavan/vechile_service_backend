import { Module } from '@nestjs/common';
import { ActivityController } from './activity.controller.js';
import { ActivityQueryService } from './activity.service.js';

@Module({
  controllers: [ActivityController],
  providers: [ActivityQueryService],
})
export class ActivityModule {}
