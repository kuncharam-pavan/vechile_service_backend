import { Module } from '@nestjs/common';
import { VechiclesModule } from '../vechicles/vechicles.module.js';
import { CustomersController } from './customers.controller.js';
import { CustomersService } from './customers.service.js';

@Module({
  imports: [VechiclesModule],
  controllers: [CustomersController],
  providers: [CustomersService],
})
export class CustomersModule {}
