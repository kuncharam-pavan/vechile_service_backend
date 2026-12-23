import 'reflect-metadata';
import { BadRequestException, ValidationPipe, type Type } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../common/permissions.js';
import { UpdateVehicleDto, VehicleQueryDto } from './DTO/vehicle.dto.js';
import { buildVehicleWhere, VechiclesService, vehicleUpdateData } from './vechicles.service.js';

const actor: AuthUser = { userId: 'user-1', email: 'advisor@shop.test', name: 'Advisor', role: 'SERVICE_ADVISOR', mechanicId: null };
const VEHICLE_ID = '5d0c9a3e-8a7b-4c1e-9f2d-6b3a1c0e7f44';

// The same pipe configuration as the application (src/app.setup.ts).
const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

function parse<T>(metatype: Type<T>, value: Record<string, unknown>, type: 'body' | 'query' = 'body'): Promise<T> {
  return pipe.transform(value, { type, metatype }) as Promise<T>;
}

async function rejection(metatype: Type<unknown>, value: Record<string, unknown>, type: 'body' | 'query' = 'body') {
  const error: unknown = await parse(metatype, value, type).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(BadRequestException);
  return ((error as BadRequestException).getResponse() as { message: string[] }).message;
}

function existingVehicle(overrides: Record<string, unknown> = {}) {
  return {
    id: VEHICLE_ID,
    registrationNumber: 'TS09EA1234',
    brand: 'Maruti Suzuki',
    model: 'Swift',
    currentMileage: 25_000,
    ...overrides,
  };
}

interface ListArgs {
  where: Prisma.VehicleWhereInput;
  skip?: number;
  take?: number;
}

function setup(existing: Record<string, unknown> | null = existingVehicle()) {
  const prisma = {
    vehicle: {
      findUnique: vi.fn(async (args: { where: { id?: string; vin?: string } }) => (args.where.id ? existing : null)),
      findMany: vi.fn<(args: ListArgs) => Promise<unknown[]>>(async () => [{ id: VEHICLE_ID }]),
      count: vi.fn<(args: ListArgs) => Promise<number>>(async () => 1),
      update: vi.fn(async (args: { data: Record<string, unknown> }) => ({ ...existing, ...args.data })),
    },
    customer: { findUnique: vi.fn() },
    $transaction: vi.fn(async (ops: unknown[]) => Promise.all(ops)),
  };
  const activity = { log: vi.fn() };
  const service = new VechiclesService(prisma as never, activity as never);
  return { prisma, activity, service };
}

describe('buildVehicleWhere', () => {
  it('matches the fuel type case-insensitively and exactly (not as a substring)', () => {
    expect(buildVehicleWhere({ fuelType: 'petrol' })).toEqual({
      type: undefined,
      customerId: undefined,
      fuelType: { equals: 'petrol', mode: 'insensitive' },
    });
  });

  it('escapes LIKE wildcards so they only match themselves', () => {
    expect(buildVehicleWhere({ fuelType: 'P_trol%\\' }).fuelType).toEqual({
      equals: 'P\\_trol\\%\\\\',
      mode: 'insensitive',
    });
  });

  it('ignores a blank fuel type', () => {
    expect(buildVehicleWhere({ fuelType: '' })).not.toHaveProperty('fuelType');
    expect(buildVehicleWhere({})).not.toHaveProperty('fuelType');
  });

  it('combines the fuel type with type, owner and search', () => {
    const where = buildVehicleWhere({
      fuelType: 'Diesel',
      type: 'SUV',
      customerId: 'cust-1',
      search: 'thar',
    });
    expect(where).toMatchObject({
      type: 'SUV',
      customerId: 'cust-1',
      fuelType: { equals: 'Diesel', mode: 'insensitive' },
    });
    expect(where.OR).toContainEqual({ brand: { contains: 'thar', mode: 'insensitive' } });
  });
});

describe('VechiclesService.getAllVechile', () => {
  it('uses the same filter for the rows and the total', async () => {
    const { prisma, service } = setup();
    const q = Object.assign(new VehicleQueryDto(), { fuelType: 'Electric', page: 2, limit: 5 });

    const result = await service.getAllVechile(q);

    const rowsWhere = prisma.vehicle.findMany.mock.calls[0][0].where;
    expect(rowsWhere).toEqual(buildVehicleWhere(q));
    expect(rowsWhere.fuelType).toEqual({ equals: 'Electric', mode: 'insensitive' });
    expect(prisma.vehicle.count).toHaveBeenCalledWith({ where: rowsWhere });
    expect(prisma.vehicle.findMany.mock.calls[0][0]).toMatchObject({ skip: 5, take: 5 });
    expect(result.meta).toEqual({ total: 1, page: 2, limit: 5, totalPages: 1 });
  });
});

describe('vehicleUpdateData', () => {
  it('maps null to null (clear) and leaves omitted fields out', async () => {
    const dto = await parse(UpdateVehicleDto, {
      registrationDate: null,
      insuranceExpiry: null,
      variant: null,
      color: null,
      manufacturingYear: null,
    });

    expect(vehicleUpdateData(dto)).toEqual({
      registrationDate: null,
      insuranceExpiry: null,
      variant: null,
      color: null,
      manufacturingYear: null,
    });
  });

  it('parses dates and keeps other values as sent', async () => {
    const dto = await parse(UpdateVehicleDto, { registrationDate: '2021-03-15', insuranceExpiry: '2027-03-14', fuelType: 'CNG' });
    const data = vehicleUpdateData(dto);
    expect(data.registrationDate).toEqual(new Date('2021-03-15'));
    expect(data.insuranceExpiry).toEqual(new Date('2027-03-14'));
    expect(data.fuelType).toBe('CNG');
    expect(Object.keys(data).sort()).toEqual(['fuelType', 'insuranceExpiry', 'registrationDate']);
  });

  it('sends nothing for an empty body', async () => {
    expect(vehicleUpdateData(await parse(UpdateVehicleDto, {}))).toEqual({});
  });
});

describe('UpdateVehicleDto validation', () => {
  it('accepts null for every optional field', async () => {
    const body = {
      variant: null,
      manufacturingYear: null,
      color: null,
      fuelType: null,
      transmission: null,
      currentMileage: null,
      vin: null,
      engineNumber: null,
      registrationDate: null,
      insuranceProvider: null,
      insuranceExpiry: null,
    };
    const dto = await parse(UpdateVehicleDto, body);
    expect(dto).toMatchObject(body);
  });

  it.each(['registrationNumber', 'type', 'brand', 'model', 'customerId'])('rejects null for the required field %s', async (field) => {
    const messages = await rejection(UpdateVehicleDto, { [field]: null });
    expect(messages.join(' ')).toContain(field);
  });

  it.each([
    ['registrationDate', 20210315],
    ['registrationDate', 'next tuesday'],
    ['insuranceExpiry', true],
    ['manufacturingYear', 'two thousand'],
    ['currentMileage', -5],
    ['variant', 42],
    ['fuelType', { name: 'Petrol' }],
  ])('still rejects an invalid %s (%j)', async (field, value) => {
    const messages = await rejection(UpdateVehicleDto, { [field]: value });
    expect(messages.join(' ')).toContain(field);
  });
});

describe('VehicleQueryDto validation', () => {
  it('trims fuelType', async () => {
    const q = await parse(VehicleQueryDto, { fuelType: '  Diesel ' }, 'query');
    expect(q.fuelType).toBe('Diesel');
  });

  it('accepts 30 characters and rejects more', async () => {
    await expect(parse(VehicleQueryDto, { fuelType: 'x'.repeat(30) }, 'query')).resolves.toBeInstanceOf(VehicleQueryDto);
    const messages = await rejection(VehicleQueryDto, { fuelType: 'x'.repeat(31) }, 'query');
    expect(messages.join(' ')).toContain('fuelType');
  });

  it('rejects a repeated fuelType parameter', async () => {
    await rejection(VehicleQueryDto, { fuelType: ['Petrol', 'Diesel'] }, 'query');
  });
});

describe('VechiclesService.updateVechilesData', () => {
  it('clears dates and optional text with null and leaves omitted fields alone', async () => {
    const { prisma, activity, service } = setup();
    const dto = await parse(UpdateVehicleDto, { registrationDate: null, insuranceExpiry: null, insuranceProvider: null });

    await service.updateVechilesData(actor, VEHICLE_ID, dto);

    expect(prisma.vehicle.update).toHaveBeenCalledWith({
      where: { id: VEHICLE_ID },
      data: { registrationDate: null, insuranceExpiry: null, insuranceProvider: null },
      include: { customer: true },
    });
    expect(activity.log).toHaveBeenCalledWith(actor, 'update', 'Vehicle', VEHICLE_ID, expect.any(String));
  });

  it('refuses to clear a recorded mileage', async () => {
    const { prisma, service } = setup(existingVehicle({ currentMileage: 25_000 }));
    const dto = await parse(UpdateVehicleDto, { currentMileage: null });

    await expect(service.updateVechilesData(actor, VEHICLE_ID, dto)).rejects.toThrow('The recorded mileage cannot be cleared');
    expect(prisma.vehicle.update).not.toHaveBeenCalled();
  });

  it('accepts null mileage while none is recorded', async () => {
    const { prisma, service } = setup(existingVehicle({ currentMileage: null }));
    const dto = await parse(UpdateVehicleDto, { currentMileage: null });

    await service.updateVechilesData(actor, VEHICLE_ID, dto);

    expect(prisma.vehicle.update.mock.calls[0][0].data).toEqual({ currentMileage: null });
  });

  it('still refuses a lower mileage and allows a higher one', async () => {
    const { prisma, service } = setup(existingVehicle({ currentMileage: 25_000 }));

    await expect(
      service.updateVechilesData(actor, VEHICLE_ID, await parse(UpdateVehicleDto, { currentMileage: 24_999 })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.vehicle.update).not.toHaveBeenCalled();

    await service.updateVechilesData(actor, VEHICLE_ID, await parse(UpdateVehicleDto, { currentMileage: 26_000 }));
    expect(prisma.vehicle.update.mock.calls[0][0].data).toEqual({ currentMileage: 26_000 });
  });

  it('does not look up VIN uniqueness when the VIN is cleared', async () => {
    const { prisma, service } = setup();

    await service.updateVechilesData(actor, VEHICLE_ID, await parse(UpdateVehicleDto, { vin: null }));

    expect(prisma.vehicle.findUnique).toHaveBeenCalledTimes(1); // only the vehicle itself
    expect(prisma.vehicle.update.mock.calls[0][0].data).toEqual({ vin: null });
  });
});
