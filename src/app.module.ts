import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { CommonModule } from './common/common.module.js';
import { AllExceptionsFilter } from './common/all-exceptions.filter.js';
import { JwtAuthGuard, PermissionsGuard } from './common/guards.js';
import { ResponseInterceptor } from './common/response.interceptor.js';
import { RequestLoggerMiddleware } from './common/request-logger.middleware.js';
import { accountTracker } from './common/throttle.js';
import { AuthModule } from './auth/auth.module.js';
import { UsersModule } from './users/users.module.js';
import { CustomersModule } from './customers/customers.module.js';
import { VechiclesModule } from './vechicles/vechicles.module.js';
import { MechanicsModule } from './mechanics/mechanics.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { BookingsModule } from './bookings/bookings.module.js';
import { ServiceOrdersModule } from './service-orders/service-orders.module.js';
import { InspectionsModule } from './inspections/inspections.module.js';
import { EstimatesModule } from './estimates/estimates.module.js';
import { PartsModule } from './parts/parts.module.js';
import { PartUsageModule } from './part-usage/part-usage.module.js';
import { SuppliersModule } from './suppliers/suppliers.module.js';
import { PurchasesModule } from './purchases/purchases.module.js';
import { PricingModule } from './pricing/pricing.module.js';
import { InvoicesModule } from './invoices/invoices.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { ServiceRemindersModule } from './service-reminders/service-reminders.module.js';
import { FeedbackModule } from './feedback/feedback.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { ActivityModule } from './activity/activity.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

// Telemetry is opt-in: only enabled when real Observe credentials are provided.
const observe =
  process.env.OBSERVE_APP_KEY && process.env.OBSERVE_APP_SECRET
    ? [
        ObserveModule.forRoot({
          appKey: process.env.OBSERVE_APP_KEY,
          appSecret: process.env.OBSERVE_APP_SECRET,
          serviceId: 'backend',
        }),
      ]
    : [];

@Module({
  imports: [
    ...observe,
    ThrottlerModule.forRoot([
      { name: 'default', ttl: 60_000, limit: 300 },
      // Per client IP + submitted e-mail; tightened on the sign-in routes.
      { name: 'account', ttl: 60_000, limit: 600, getTracker: accountTracker },
    ]),
    CommonModule,
    AuthModule,
    UsersModule,
    CustomersModule,
    VechiclesModule,
    MechanicsModule,
    CatalogModule,
    BookingsModule,
    ServiceOrdersModule,
    InspectionsModule,
    EstimatesModule,
    PartsModule,
    PartUsageModule,
    SuppliersModule,
    PurchasesModule,
    PricingModule,
    InvoicesModule,
    PaymentsModule,
    NotificationsModule,
    ServiceRemindersModule,
    FeedbackModule,
    DashboardModule,
    ReportsModule,
    SettingsModule,
    ActivityModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    // Order matters: rate limit → authenticate → authorise.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestLoggerMiddleware).forRoutes('*path');
  }
}
