import { Body, Controller, Get, Put } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, Public, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { UpdateSettingsDto } from './DTO/settings.dto.js';
import { SettingsService } from './settings.service.js';

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  /** Any signed-in user (invoices, booking hours and branding need it). */
  @Get()
  get() {
    return this.settings.get();
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('branding')
  branding() {
    return this.settings.branding();
  }

  @RequirePermissions('settings.manage')
  @Put()
  update(@CurrentUser() user: AuthUser, @Body() dto: UpdateSettingsDto) {
    return this.settings.update(user, dto);
  }
}
