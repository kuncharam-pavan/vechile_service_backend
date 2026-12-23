import { Module } from '@nestjs/common';
import { ServiceOrdersModule } from '../service-orders/service-orders.module.js';
import { BookingsController } from './bookings.controller.js';
import { BookingsService } from './bookings.service.js';

@Module({
  imports: [ServiceOrdersModule],
  controllers: [BookingsController],
  providers: [BookingsService],
})
export class BookingsModule {}
