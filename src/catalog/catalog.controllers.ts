import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import {
  CatalogQueryDto,
  CreateLabourRateDto,
  CreateServiceCategoryDto,
  CreateServicePackageDto,
  LabourRateQueryDto,
  ServicePackageQueryDto,
  UpdateLabourRateDto,
  UpdateServiceCategoryDto,
  UpdateServicePackageDto,
} from './DTO/catalog.dto.js';
import { LabourRatesService } from './labour-rates.service.js';
import { ServiceCategoriesService } from './service-categories.service.js';
import { ServicePackagesService } from './service-packages.service.js';

@Controller('service-categories')
export class ServiceCategoriesController {
  constructor(private readonly categories: ServiceCategoriesService) {}

  @RequirePermissions('catalog.read')
  @Get()
  list(@Query() q: CatalogQueryDto) {
    return this.categories.list(q);
  }

  @RequirePermissions('catalog.read')
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.categories.get(id);
  }

  @RequirePermissions('catalog.write')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateServiceCategoryDto) {
    return this.categories.create(user, dto);
  }

  @RequirePermissions('catalog.write')
  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateServiceCategoryDto) {
    return this.categories.update(user, id, dto);
  }

  @RequirePermissions('catalog.write')
  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.categories.remove(user, id);
  }
}

@Controller('service-packages')
export class ServicePackagesController {
  constructor(private readonly packages: ServicePackagesService) {}

  @RequirePermissions('catalog.read')
  @Get()
  list(@Query() q: ServicePackageQueryDto) {
    return this.packages.list(q);
  }

  @RequirePermissions('catalog.read')
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.packages.get(id);
  }

  @RequirePermissions('catalog.write')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateServicePackageDto) {
    return this.packages.create(user, dto);
  }

  @RequirePermissions('catalog.write')
  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateServicePackageDto) {
    return this.packages.update(user, id, dto);
  }

  @RequirePermissions('catalog.write')
  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.packages.remove(user, id);
  }
}

@Controller('labour-rates')
export class LabourRatesController {
  constructor(private readonly rates: LabourRatesService) {}

  @RequirePermissions('catalog.read')
  @Get()
  list(@Query() q: LabourRateQueryDto) {
    return this.rates.list(q);
  }

  @RequirePermissions('catalog.read')
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.rates.get(id);
  }

  @RequirePermissions('catalog.write')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateLabourRateDto) {
    return this.rates.create(user, dto);
  }

  @RequirePermissions('catalog.write')
  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateLabourRateDto) {
    return this.rates.update(user, id, dto);
  }

  @RequirePermissions('catalog.write')
  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.rates.remove(user, id);
  }
}
