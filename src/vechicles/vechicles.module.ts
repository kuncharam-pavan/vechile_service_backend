import { Module } from '@nestjs/common';
import { VechiclesController } from './vechicles.controller.js';
import { VechiclesService } from './vechicles.service.js';

@Module({
  controllers: [VechiclesController],
  providers: [VechiclesService],
  exports: [VechiclesService],
})
export class VechiclesModule {}
