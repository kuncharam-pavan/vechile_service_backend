import type { BookingStatus } from '@prisma/client';

/** Status changes allowed through PATCH /bookings/:id/status. CHECKED_IN is set only by check-in. */
export const BOOKING_TRANSITIONS: Record<BookingStatus, readonly BookingStatus[]> = {
  PENDING: ['CONFIRMED', 'CANCELLED', 'NO_SHOW'],
  CONFIRMED: ['CANCELLED', 'NO_SHOW'],
  CHECKED_IN: [],
  CANCELLED: [],
  NO_SHOW: [],
};

export const OPEN_BOOKING_STATUSES: BookingStatus[] = ['PENDING', 'CONFIRMED'];
/** Bookings that no longer occupy a slot. */
export const SLOT_FREE_STATUSES: BookingStatus[] = ['CANCELLED', 'NO_SHOW'];

/** Allowed lateness when a booking time is picked "now" in a form. */
export const PAST_TOLERANCE_MS = 5 * 60_000;

export function canChangeBookingStatus(from: BookingStatus, to: BookingStatus): boolean {
  return BOOKING_TRANSITIONS[from].includes(to);
}

function minutesOf(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * True when `when` (server local time; set TZ to the workshop's zone) falls in
 * [openingTime, closingTime). Malformed settings disable the check.
 */
export function isWithinOpeningHours(when: Date, openingTime: string, closingTime: string): boolean {
  const open = minutesOf(openingTime);
  const close = minutesOf(closingTime);
  if (open === null || close === null || open >= close) return true;
  const minutes = when.getHours() * 60 + when.getMinutes();
  return minutes >= open && minutes < close;
}

/** The clock hour containing `when`: [start, end). */
export function slotWindow(when: Date): { start: Date; end: Date } {
  const start = new Date(when);
  start.setMinutes(0, 0, 0);
  return { start, end: new Date(start.getTime() + 60 * 60_000) };
}

/** Stable integer id for a slot, used as a transaction-scoped advisory lock key. */
export function slotKey(when: Date): number {
  return Math.floor(slotWindow(when).start.getTime() / 3_600_000);
}

export function isInPast(when: Date, now = new Date()): boolean {
  return when.getTime() < now.getTime() - PAST_TOLERANCE_MS;
}
