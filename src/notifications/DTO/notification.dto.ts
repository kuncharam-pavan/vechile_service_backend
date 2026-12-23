import { Transform } from 'class-transformer';
import { IsEnum, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { NotificationChannel, NotificationStatus } from '@prisma/client';
import { PaginationQueryDto, trim } from '../../common/pagination.js';

const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

/** A one-off message from the workshop to a customer (type CUSTOM). */
export class CreateNotificationDto {
  @IsUUID()
  customerId: string;

  @IsEnum(NotificationChannel)
  channel: NotificationChannel;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  subject?: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  message: string;

  @IsOptional()
  @IsUUID()
  vehicleId?: string;
}

export class NotificationQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(NotificationStatus)
  status?: NotificationStatus;

  @IsOptional()
  @IsEnum(NotificationChannel)
  channel?: NotificationChannel;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @Transform(upper)
  @IsString()
  @MaxLength(40)
  type?: string;
}
