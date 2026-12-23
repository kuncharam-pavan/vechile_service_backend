import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../common/decorators.js';
import type { AuthUser } from '../common/permissions.js';
import { CreateFeedbackDto, FeedbackQueryDto, RespondFeedbackDto } from './DTO/feedback.dto.js';
import { FeedbackService } from './feedback.service.js';

@Controller('feedback')
export class FeedbackController {
  constructor(private readonly feedback: FeedbackService) {}

  @RequirePermissions('feedback.read')
  @Get()
  list(@Query() q: FeedbackQueryDto) {
    return this.feedback.list(q);
  }

  // Static route before ':id'.
  @RequirePermissions('feedback.read')
  @Get('summary')
  summary() {
    return this.feedback.summary();
  }

  @RequirePermissions('feedback.read')
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.feedback.get(id);
  }

  @RequirePermissions('feedback.write')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateFeedbackDto) {
    return this.feedback.create(user, dto);
  }

  @RequirePermissions('feedback.write')
  @Patch(':id/respond')
  respond(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RespondFeedbackDto) {
    return this.feedback.respond(user, id, dto);
  }

  @RequirePermissions('feedback.write')
  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.feedback.remove(user, id);
  }
}
