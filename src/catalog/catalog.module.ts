import { Module } from '@nestjs/common';
import { LabourRatesController, ServiceCategoriesController, ServicePackagesController } from './catalog.controllers.js';
import { LabourRatesService } from './labour-rates.service.js';
import { ServiceCategoriesService } from './service-categories.service.js';
import { ServicePackagesService } from './service-packages.service.js';

/** Service categories, packages and labour rates (the workshop's price list). */
@Module({
  controllers: [ServiceCategoriesController, ServicePackagesController, LabourRatesController],
  providers: [ServiceCategoriesService, ServicePackagesService, LabourRatesService],
  exports: [ServiceCategoriesService, ServicePackagesService, LabourRatesService],
})
export class CatalogModule {}
