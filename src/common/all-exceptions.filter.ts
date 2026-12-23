import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import { isProduction } from './config.js';

const GENERIC_500 = 'Internal server error';
const UNAVAILABLE = 'The service is temporarily unavailable. Please try again shortly.';

/**
 * Every error leaves the API as { success: false, statusCode, message, errors?, path, timestamp }.
 *
 * Unexpected errors (anything that is not an HttpException or a mapped Prisma error)
 * answer with a generic 500 and are logged with their stack on the server only; in
 * production no 500 response ever carries an internal message.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = GENERIC_500;
    let errors: string[] | undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        message = body;
      } else if (typeof body === 'object' && body !== null) {
        const m = (body as { message?: unknown }).message;
        if (Array.isArray(m)) {
          errors = m.map(String);
          message = errors[0] ?? 'Validation failed';
        } else if (typeof m === 'string' && m) {
          message = m;
        }
      }
      if (status >= 500) this.logger.error(`${req.method} ${req.originalUrl}: ${message}`, exception.stack);
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      switch (exception.code) {
        case 'P2002': {
          status = HttpStatus.CONFLICT;
          const target = (exception.meta?.target as string[] | string | undefined) ?? 'field';
          message = `A record with this ${Array.isArray(target) ? target.join(', ') : target} already exists`;
          break;
        }
        case 'P2025':
          status = HttpStatus.NOT_FOUND;
          message = 'Record not found';
          break;
        case 'P2003':
          status = HttpStatus.CONFLICT;
          message = 'This record is referenced by other records and cannot be changed or removed';
          break;
        case 'P2000':
          status = HttpStatus.BAD_REQUEST;
          message = 'A value is too long for one of the fields';
          break;
        case 'P2020':
          // e.g. a quantity × price that does not fit the money column.
          status = HttpStatus.BAD_REQUEST;
          message = 'A value is out of range for one of the fields';
          break;
        case 'P2034':
          // Write conflict or deadlock between concurrent transactions.
          status = HttpStatus.CONFLICT;
          message = 'The record was changed by another request at the same time. Please try again.';
          break;
        case 'P2024': // timed out waiting for a database connection
        case 'P2028': // interactive transaction timed out or was closed
          status = HttpStatus.SERVICE_UNAVAILABLE;
          message = UNAVAILABLE;
          this.logger.error(`Prisma ${exception.code} on ${req.method} ${req.originalUrl}: ${exception.message}`);
          break;
        default:
          this.logger.error(`Prisma ${exception.code} on ${req.method} ${req.originalUrl}: ${exception.message}`, exception.stack);
      }
    } else if (exception instanceof Prisma.PrismaClientValidationError) {
      // e.g. `null` sent for a required column through a partial-update DTO.
      status = HttpStatus.BAD_REQUEST;
      message = 'Invalid value for one or more fields';
    } else if (exception instanceof Prisma.PrismaClientInitializationError) {
      // The database cannot be reached (down, wrong credentials, network).
      status = HttpStatus.SERVICE_UNAVAILABLE;
      message = UNAVAILABLE;
      this.logger.error(`Database unavailable on ${req.method} ${req.originalUrl}: ${exception.message}`);
    } else if (exception instanceof Error) {
      this.logger.error(`${req.method} ${req.originalUrl}: ${exception.message}`, exception.stack);
    } else {
      this.logger.error(`${req.method} ${req.originalUrl}: a non-Error value (${typeof exception}) was thrown`);
    }

    // Defence in depth: whatever produced it, a production 500 never describes internals.
    if (status === HttpStatus.INTERNAL_SERVER_ERROR && isProduction()) {
      message = GENERIC_500;
      errors = undefined;
    }

    // A streamed response that failed midway can no longer be replaced by an error body.
    if (res.headersSent) {
      res.end();
      return;
    }

    res.status(status).json({
      success: false,
      statusCode: status,
      message,
      ...(errors ? { errors } : {}),
      path: req.originalUrl,
      timestamp: new Date().toISOString(),
    });
  }
}
