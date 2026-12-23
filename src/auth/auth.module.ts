import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { jwtExpiresIn, jwtSecret } from '../common/config.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtStrategy } from './jwt.startegy.js';
import { PasswordResetMailer } from './password-reset.mailer.js';

@Module({
  imports: [
    PassportModule,
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: jwtSecret(),
        // HMAC-SHA256 only: tokens signed with any other algorithm are refused.
        signOptions: { algorithm: 'HS256', expiresIn: jwtExpiresIn() as `${number}h` },
        verifyOptions: { algorithms: ['HS256'] },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtStrategy, PasswordResetMailer],
  exports: [AuthService],
})
export class AuthModule {}
