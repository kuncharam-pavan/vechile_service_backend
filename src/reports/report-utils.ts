import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { round2 } from '../common/money.js';

/**
 * Pure date-range and time-series helpers shared by the dashboard and reports.
 *
 * Calendar days/months are those of the server process time zone (set the
 * standard `TZ` environment variable, e.g. TZ=Asia/Kolkata, in production).
 * SQL bucketing uses the same IANA zone so JS keys and SQL keys always agree.
 */

export const DAY_MS = 86_400_000;
export const MAX_RANGE_DAYS = 366;
export const DEFAULT_RANGE_DAYS = 30;

export function reportTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export function startOfDay(d: Date): Date {
  const r = new Date(d);
  r.setHours(0, 0, 0, 0);
  return r;
}

export function endOfDay(d: Date): Date {
  const r = new Date(d);
  r.setHours(23, 59, 59, 999);
  return r;
}

export function addDays(d: Date, days: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + days);
  return r;
}

export function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

export function addMonths(d: Date, months: number): Date {
  return new Date(d.getFullYear(), d.getMonth() + months, 1);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Local calendar day, `YYYY-MM-DD`. */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local calendar month, `YYYY-MM`. */
export function monthKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses `YYYY-MM-DD` as a local calendar date, or any full ISO-8601 timestamp. */
export function parseDateParam(value: string, name: string): Date {
  const m = DATE_ONLY.exec(value);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const date = new Date(y, mo - 1, d);
    if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) {
      throw new BadRequestException(`${name} is not a valid calendar date`);
    }
    return date;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException(`${name} must be an ISO date (YYYY-MM-DD)`);
  }
  return date;
}

/** Inclusive number of calendar days between two instants. */
export function countDays(from: Date, to: Date): number {
  return Math.round((startOfDay(to).getTime() - startOfDay(from).getTime()) / DAY_MS) + 1;
}

export interface DateRange {
  from: Date;
  to: Date;
}

/**
 * Whole local days: `from` = start of its day, `to` = end of its day.
 * Defaults to the last `defaultDays` days (30 unless given) including today; a
 * missing `from` is derived from `to`, and a missing `to` is today (or `from`
 * when that is in the future). Rejects inverted ranges and ranges over 366 days.
 */
export function resolveRange(
  from?: string,
  to?: string,
  now: Date = new Date(),
  defaultDays: number = DEFAULT_RANGE_DAYS,
): DateRange {
  let end: Date;
  let start: Date;
  if (to) {
    end = endOfDay(parseDateParam(to, 'to'));
    start = startOfDay(from ? parseDateParam(from, 'from') : addDays(end, -(defaultDays - 1)));
  } else {
    start = from ? startOfDay(parseDateParam(from, 'from')) : startOfDay(addDays(now, -(defaultDays - 1)));
    end = endOfDay(from ? maxDate(start, now) : now);
  }
  if (start.getTime() > end.getTime()) {
    throw new BadRequestException('from must be on or before to');
  }
  if (countDays(start, end) > MAX_RANGE_DAYS) {
    throw new BadRequestException(`The date range cannot exceed ${MAX_RANGE_DAYS} days`);
  }
  return { from: start, to: end };
}

function maxDate(a: Date, b: Date): Date {
  return a.getTime() > b.getTime() ? a : b;
}

/** Every local day key from `from` to `to`, inclusive. */
export function dayKeys(from: Date, to: Date): string[] {
  const keys: string[] = [];
  for (let d = startOfDay(from); d.getTime() <= to.getTime(); d = addDays(d, 1)) keys.push(dayKey(d));
  return keys;
}

/** Every local month key touched by `from`..`to`, inclusive. */
export function monthKeys(from: Date, to: Date): string[] {
  const keys: string[] = [];
  for (let d = startOfMonth(from); d.getTime() <= to.getTime(); d = addMonths(d, 1)) keys.push(monthKey(d));
  return keys;
}

export interface SeriesRow {
  key: string;
  value: number | string | null | { toString(): string };
}

/**
 * Turns sparse aggregate rows into a continuous series over `keys`, summing
 * rows that share a key (e.g. payments and negative refunds) and filling gaps
 * with 0. Rows whose key is outside `keys` are ignored.
 */
export function fillSeries(keys: string[], rows: SeriesRow[]): Array<{ key: string; value: number }> {
  const totals = new Map<string, number>();
  for (const r of rows) {
    const v = r.value === null || r.value === undefined ? 0 : Number(r.value.toString());
    totals.set(r.key, (totals.get(r.key) ?? 0) + (Number.isFinite(v) ? v : 0));
  }
  return keys.map((key) => ({ key, value: round2(totals.get(key) ?? 0) }));
}

/** Counts per enum value, in the enum's order, with missing values as 0. */
export function fillCounts<T extends string>(
  values: readonly T[],
  rows: Array<{ key: T; count: number }>,
): Array<{ key: T; count: number }> {
  const map = new Map<T, number>();
  for (const r of rows) map.set(r.key, (map.get(r.key) ?? 0) + r.count);
  return values.map((key) => ({ key, count: map.get(key) ?? 0 }));
}

/**
 * A SQL expression for a JS instant as a UTC `timestamp`, matching how Prisma
 * stores DateTime columns. Independent of the database session time zone.
 */
export function utcTimestamp(d: Date): Prisma.Sql {
  return Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}
