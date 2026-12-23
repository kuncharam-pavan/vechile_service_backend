import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { CreateVehicleDto, UpdateVehicleDto, VehicleQueryDto } from './DTO/vehicle.dto.js';
import { RegisterVehicleDto } from './DTO/register-vehicle.dto.js';
import { VechiclesService } from './vechicles.service.js';

@Controller('vehicles')
export class VechiclesController {
  constructor(private readonly vechileService: VechiclesService) {}

  @RequirePermissions('vehicles.write')
  @Post()
  createVechile(@CurrentUser() user: AuthUser, @Body() dto: CreateVehicleDto) {
    return this.vechileService.createVechile(user, dto);
  }

  @RequirePermissions('vehicles.write', 'customers.write')
  @Post('register')
  register(@CurrentUser() user: AuthUser, @Body() dto: RegisterVehicleDto) {
    return this.vechileService.register(user, dto);
  }

  @RequirePermissions('vehicles.read')
  @Get()
  getAllVechile(@Query() q: VehicleQueryDto) {
    return this.vechileService.getAllVechile(q);
  }

  @RequirePermissions('vehicles.read')
  @Get(':id')
  getOneVechile(@Param('id', ParseUUIDPipe) id: string) {
    return this.vechileService.getOneVechile(id);
  }

  @RequirePermissions('vehicles.read', 'jobs.read')
  @Get(':id/history')
  history(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.vechileService.history(id, user);
  }

  @RequirePermissions('vehicles.write')
  @Patch(':id')
  updateVechile(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateVehicleDto) {
    return this.vechileService.updateVechilesData(user, id, dto);
  }

  // Previously @Param() without a key passed the whole params object and the
  // service threw when the vehicle *did* exist; both are fixed.
  @RequirePermissions('vehicles.delete')
  @Delete(':id')
  deleteVechile(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.vechileService.deleteVechile(user, id);
  }
}
