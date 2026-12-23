import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { map, type Observable } from 'rxjs';

const SENSITIVE_KEYS = new Set(['passwordHash', 'tokenVersion']);

/**
 * Converts Prisma Decimals to numbers and removes credential fields anywhere in
 * the payload (defence in depth: services already select safe columns).
 */
export function serialize(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Prisma.Decimal.isDecimal(value)) return (value as Prisma.Decimal).toNumber();
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value.map(serialize);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k)) continue;
      out[k] = serialize(v);
    }
    return out;
  }
  return value;
}

function isPaged(v: unknown): v is { data: unknown[]; meta: unknown } {
  return (
    typeof v === 'object' &&
    v !== null &&
    Array.isArray((v as { data?: unknown }).data) &&
    'meta' in v &&
    Object.keys(v).length === 2
  );
}

/** Wraps every successful response as { success: true, data, meta? }. */
@Injectable()
export class ResponseInterceptor implements NestInterceptor {
  intercept(_ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      map((body: unknown) => {
        const s = serialize(body);
        if (isPaged(s)) return { success: true, data: s.data, meta: s.meta };
        return { success: true, data: s ?? null };
      }),
    );
  }
}
