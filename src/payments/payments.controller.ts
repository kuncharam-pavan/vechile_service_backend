import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import {
  CreatePaymentDto,
  PaymentQueryDto,
  PaymentSummaryQueryDto,
  RefundDto,
  RefundQueryDto,
  RefundSummaryQueryDto,
} from './DTO/payment.dto.js';
import { PaymentsService } from './payments.service.js';

@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @RequirePermissions('billing.read')
  @Get()
  list(@Query() q: PaymentQueryDto) {
    return this.payments.list(q);
  }

  @RequirePermissions('payments.write')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePaymentDto) {
    return this.payments.create(user, dto);
  }

  // The static GET routes below are declared before ':id' so "summary" and
  // "refunds" are not parsed as payment ids.
  @RequirePermissions('billing.read')
  @Get('summary')
  summary(@Query() q: PaymentSummaryQueryDto) {
    return this.payments.summary(q);
  }

  @RequirePermissions('billing.read')
  @Get('refunds')
  listRefunds(@Query() q: RefundQueryDto) {
    return this.payments.listRefunds(q);
  }

  @RequirePermissions('billing.read')
  @Get('refunds/summary')
  refundSummary(@Query() q: RefundSummaryQueryDto) {
    return this.payments.refundSummary(q);
  }

  @RequirePermissions('billing.read')
  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.payments.findOne(id);
  }

  @RequirePermissions('payments.refund')
  @Post(':id/refund')
  refund(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RefundDto) {
    return this.payments.refund(user, id, dto);
  }
}
