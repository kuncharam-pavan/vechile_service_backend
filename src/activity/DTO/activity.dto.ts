import { Transform } from 'class-transformer';
import { IsDateString, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { PaginationQueryDto, trim } from '../../common/pagination.js';

export class ActivityQueryDto extends PaginationQueryDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(/^[A-Za-z]{1,40}$/, { message: 'entity must be an entity name such as ServiceOrder' })
  entity?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(40)
  action?: string;

  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}
