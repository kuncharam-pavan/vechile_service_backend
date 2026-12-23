import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { isProduction } from './config.js';

@Injectable()
export class RequestLoggerMiddleware implements NestMiddleware {
  private readonly logger = new Logger('HTTP');

  use(req: Request, res: Response, next: NextFunction) {
    const start = Date.now();
    // Query strings carry search terms (customer names, phone numbers): kept out of production logs.
    const url = isProduction() ? req.originalUrl.split('?')[0] : req.originalUrl;
    res.on('finish', () => {
      const user = (req as Request & { user?: { userId?: string } }).user;
      const line = `${req.method} ${url} ${res.statusCode} ${Date.now() - start}ms${
        user?.userId ? ` user=${user.userId}` : ''
      }`;
      if (res.statusCode >= 500) this.logger.error(line);
      else if (res.statusCode >= 400) this.logger.warn(line);
      else this.logger.log(line);
    });
    next();
  }
}
