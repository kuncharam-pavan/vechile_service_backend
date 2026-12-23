import { Module } from '@nestjs/common';
import { DiscountsController } from './discounts.controller.js';
import { DiscountsService } from './discounts.service.js';
import { TaxRatesController } from './tax-rates.controller.js';
import { TaxRatesService } from './tax-rates.service.js';

/** Discounts and taxes: configured here, applied by invoices (and estimates). */
@Module({
  controllers: [TaxRatesController, DiscountsController],
  providers: [TaxRatesService, DiscountsService],
  exports: [TaxRatesService, DiscountsService],
})
export class PricingModule {}
