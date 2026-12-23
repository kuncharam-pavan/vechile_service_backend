import { IsOptional, IsString, MaxLength } from 'class-validator';

/** `from` / `to` as YYYY-MM-DD (local calendar days) or full ISO timestamps; parsed by resolveRange. */
export class DateRangeQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  from?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  to?: string;
}
