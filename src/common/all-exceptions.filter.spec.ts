import {
  ArgumentsHost,
  BadRequestException,
  ConflictException,
  HttpException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AllExceptionsFilter } from './all-exceptions.filter.js';

interface Captured {
  status?: number;
  body?: Record<string, unknown>;
  ended: boolean;
}

function run(exception: unknown, headersSent = false): Captured {
  const captured: Captured = { ended: false };
  const res = {
    headersSent,
    status(code: number) {
      captured.status = code;
      return this;
    },
    json(body: Record<string, unknown>) {
      captured.body = body;
      return this;
    },
    end() {
      captured.ended = true;
    },
  };
  const req = { method: 'POST', originalUrl: '/api/things?x=1' };
  const host = {
    switchToHttp: () => ({ getResponse: () => res, getRequest: () => req }),
  } as unknown as ArgumentsHost;
  new AllExceptionsFilter().catch(exception, host);
  return captured;
}

const known = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('internal query details', { code, clientVersion: 'test', meta });

describe('AllExceptionsFilter', () => {
  const originalEnv = process.env.NODE_ENV;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
    vi.restoreAllMocks();
  });

  it('wraps HttpExceptions in the error envelope', () => {
    const out = run(new ConflictException('Already exists'));
    expect(out.status).toBe(409);
    expect(out.body).toMatchObject({ success: false, statusCode: 409, message: 'Already exists', path: '/api/things?x=1' });
    expect(typeof out.body?.timestamp).toBe('string');
    expect(out.body).not.toHaveProperty('errors');
  });

  it('lists every validation message and uses the first as the message', () => {
    const out = run(new BadRequestException(['email must be an email', 'password is too short']));
    expect(out.status).toBe(400);
    expect(out.body?.message).toBe('email must be an email');
    expect(out.body?.errors).toEqual(['email must be an email', 'password is too short']);
  });

  it('never leaks the message or stack of an unexpected error', () => {
    const out = run(new Error('connect ECONNREFUSED secret-host:5432'));
    expect(out.status).toBe(500);
    expect(out.body?.message).toBe('Internal server error');
    expect(JSON.stringify(out.body)).not.toContain('secret-host');
    expect(JSON.stringify(out.body)).not.toContain('at ');
  });

  it('in production, a 500 never carries a custom message', () => {
    const detailed = new HttpException('Template failed at /srv/app/views/invoice.hbs', 500);
    expect(run(detailed).body?.message).toBe('Template failed at /srv/app/views/invoice.hbs');

    process.env.NODE_ENV = 'production';
    const crash = run(detailed);
    expect(crash.status).toBe(500);
    expect(crash.body?.message).toBe('Internal server error');
    expect(run({ thrown: 'not an Error' }).body?.message).toBe('Internal server error');
    // Deliberate, client-facing messages on other statuses are kept.
    expect(run(new BadRequestException('fine')).body?.message).toBe('fine');
    const unavailable = run(new ServiceUnavailableException('Database unavailable'));
    expect(unavailable.status).toBe(503);
    expect(unavailable.body?.message).toBe('Database unavailable');
  });

  it('maps Prisma errors to client statuses without exposing query details', () => {
    expect(run(known('P2002', { target: ['email'] })).body).toMatchObject({
      statusCode: 409,
      message: 'A record with this email already exists',
    });
    expect(run(known('P2025')).status).toBe(404);
    expect(run(known('P2003')).status).toBe(409);
    expect(run(known('P2000')).status).toBe(400);
    expect(run(known('P2020')).status).toBe(400);
    expect(run(known('P2034')).status).toBe(409);
    expect(run(known('P2024')).status).toBe(503);
    const unknown = run(known('P2010'));
    expect(unknown.status).toBe(500);
    expect(JSON.stringify(unknown.body)).not.toContain('internal query details');
    expect(run(new Prisma.PrismaClientValidationError('bad arg', { clientVersion: 'test' })).status).toBe(400);
    const down = run(new Prisma.PrismaClientInitializationError("Can't reach database server", 'test'));
    expect(down.status).toBe(503);
    expect(JSON.stringify(down.body)).not.toContain('reach database');
  });

  it('does not try to write a body once headers were sent', () => {
    const out = run(new Error('stream broke'), true);
    expect(out.status).toBeUndefined();
    expect(out.ended).toBe(true);
  });
});
