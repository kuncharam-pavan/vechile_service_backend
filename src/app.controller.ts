import { Controller, Get } from '@nestjs/common';
import { Public } from './common/decorators.js';
import { AppService } from './app.service.js';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  /** Liveness + database readiness probe. */
  @Public()
  @Get('health')
  health() {
    return this.appService.health();
  }
}
