import { Type } from 'class-transformer';
import { IsOptional, IsUUID, ValidateNested } from 'class-validator';
import { OmitType } from '@nestjs/mapped-types';
import { createDto } from '../../customers/DTO/customer.dto.js';
import { VehicleFieldsDto } from './vehicle.dto.js';

export class NewCustomerDto extends OmitType(createDto, ['vehicle'] as const) {}

export class RegisterVehicleDto {
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => NewCustomerDto)
  customer?: NewCustomerDto;

  @ValidateNested()
  @Type(() => VehicleFieldsDto)
  vehicle: VehicleFieldsDto;
}
