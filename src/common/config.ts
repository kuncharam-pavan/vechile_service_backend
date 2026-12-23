/**
 * Runtime configuration read from the process environment. Required values are
 * validated at startup so the server never boots with an insecure fallback.
 */
export function jwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error(
      'JWT_SECRET is missing or shorter than 32 characters. Set it in the backend environment before starting the server.',
    );
  }
  return secret;
}

export function jwtExpiresIn(): string {
  return process.env.JWT_EXPIRES_IN ?? '8h';
}

/** Lifetime of a "keep me signed in" token. */
export function jwtRememberExpiresIn(): string {
  return process.env.JWT_REMEMBER_EXPIRES_IN ?? '7d';
}

/** Public URL of the web app, used in password-reset links. Defaults to the first CORS origin. */
export function appUrl(): string {
  return (process.env.APP_URL ?? corsOrigins()[0] ?? 'http://localhost:5173').replace(/\/+$/, '');
}

export function corsOrigins(): string[] {
  return (process.env.CORS_ORIGIN ?? 'http://localhost:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
}

export function isProduction(): boolean {
  return process.env.NODE_ENV === 'production';
}
