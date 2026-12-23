import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { BookingsService } from './bookings.service.js';
import { BookingQueryDto, BookingStatusDto, CheckInDto, CreateBookingDto, UpdateBookingDto } from './DTO/booking.dto.js';

@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookingsService: BookingsService) {}

  @RequirePermissions('bookings.read')
  @Get()
  list(@Query() q: BookingQueryDto) {
    return this.bookingsService.list(q);
  }

  @RequirePermissions('bookings.write')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateBookingDto) {
    return this.bookingsService.create(user, dto);
  }

  @RequirePermissions('bookings.read')
  @Get(':id')
  getOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.bookingsService.getOne(id);
  }

  @RequirePermissions('bookings.write')
  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateBookingDto) {
    return this.bookingsService.update(user, id, dto);
  }

  @RequirePermissions('bookings.write')
  @Patch(':id/status')
  updateStatus(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: BookingStatusDto,
  ) {
    return this.bookingsService.updateStatus(user, id, dto);
  }

  /** Creates the job card for this booking; returns the job card. */
  @RequirePermissions('bookings.write', 'jobs.write')
  @Post(':id/check-in')
  checkIn(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CheckInDto) {
    return this.bookingsService.checkIn(user, id, dto);
  }
}
