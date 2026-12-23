/**
 * Rate-limit tracker for the named `account` throttler: client IP plus the
 * e-mail address submitted in the body. Credential guessing against one account
 * is capped without locking out colleagues who share an office IP address.
 */
export function accountTracker(req: { ip?: string; body?: unknown }): string {
  const body = req.body as { email?: unknown } | undefined;
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase().slice(0, 120) : '';
  return `${req.ip ?? 'unknown'}|${email}`;
}
