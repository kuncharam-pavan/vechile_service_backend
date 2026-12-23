import { Transform } from 'class-transformer';
import { IsBoolean, IsEmail, IsNotEmpty, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { trim } from '../../common/pagination.js';

const lower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

// bcrypt only uses the first 72 bytes, so cap there.
export const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{8,72}$/;
export const PASSWORD_MESSAGE = 'password must be 8-72 characters and include a letter and a number';

// Public signup has no role field: with whitelist + forbidNonWhitelisted a
// client that sends `role` gets a 400, and new accounts start inactive until an
// administrator approves them and assigns a role.
export class SignUpDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @Length(2, 80)
  name: string;

  @Transform(lower)
  @IsEmail()
  @MaxLength(120)
  email: string;

  @IsOptional()
  @Transform(trim)
  @Matches(/^[0-9+\-\s]{7,15}$/, { message: 'phone must be a valid phone number' })
  phone?: string;

  @IsString()
  @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  password: string;
}

export class LoginDto {
  @Transform(lower)
  @IsEmail()
  email: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(72)
  password: string;

  /** Keep me signed in: issues a longer-lived token (JWT_REMEMBER_EXPIRES_IN, default 7d). */
  @IsOptional()
  @IsBoolean()
  remember?: boolean;
}

export class ForgotPasswordDto {
  @Transform(lower)
  @IsEmail()
  @MaxLength(120)
  email: string;
}

export class ResetPasswordDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{32,128}$/, { message: 'This reset link is invalid or has expired' })
  token: string;

  @IsString()
  @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  password: string;
}

export class ChangePasswordDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(72)
  currentPassword: string;

  @IsString()
  @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  newPassword: string;
}
