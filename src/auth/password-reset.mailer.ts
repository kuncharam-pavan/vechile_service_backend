import { Injectable, Logger } from '@nestjs/common';

/**
 * Reset links are bearer secrets, so they are only written to the log when
 * NODE_ENV explicitly says this is a development or test run. An unset or
 * misspelt NODE_ENV on a real server therefore never leaks them (fail closed).
 */
function mayLogResetLinks(): boolean {
  const env = process.env.NODE_ENV;
  return env === 'development' || env === 'test';
}

/**
 * Delivers password-reset links. No e-mail gateway is configured in this
 * project: in development the link is written to the server log so the flow
 * can be exercised locally; everywhere else nothing secret is logged and a
 * warning tells the operator to connect a real provider (SMTP, SES, SendGrid…) here.
 */
@Injectable()
export class PasswordResetMailer {
  private readonly logger = new Logger('PasswordReset');

  async send(to: { name: string; email: string }, link: string, minutesValid: number): Promise<void> {
    if (!mayLogResetLinks()) {
      this.logger.warn(
        'A password reset was requested, but no e-mail gateway is configured, so the link was not delivered. ' +
          '(Set NODE_ENV=development on a local machine to have reset links written to this log.)',
      );
      return;
    }
    this.logger.log(`[EMAIL] → ${to.email} | Hi ${to.name}, reset your password (valid ${minutesValid} min): ${link}`);
  }
}
