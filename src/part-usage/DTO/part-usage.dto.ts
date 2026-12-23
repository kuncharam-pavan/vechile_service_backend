import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { PaginationQueryDto } from '../../common/pagination.js';

export class CreatePartUsageDto {
  @IsUUID()
  serviceOrderId: string;

  @IsUUID()
  partId: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  quantity: number;
}

// Only the quantity can change; the order/part pair is fixed once created
// (delete and re-add to change them). The unit price is a snapshot taken from
// the part at creation time and is never supplied by the client.
export class UpdatePartUsageDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  quantity: number;
}

export class QueryPartUsageDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID()
  serviceOrderId?: string;

  @IsOptional()
  @IsUUID()
  partId?: string;
}
