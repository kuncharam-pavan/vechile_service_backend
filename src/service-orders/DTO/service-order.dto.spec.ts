import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import {
  createServiceOrderDto,
  PRIORITIES,
  ServiceOrderQueryDto,
  updateServiceOrderDto,
} from './service-order.dto.js';

/** Same options as the global ValidationPipe in app.setup.ts. */
const PIPE_OPTIONS = { whitelist: true, forbidNonWhitelisted: true };

async function check<T extends object>(cls: new () => T, plain: Record<string, unknown>) {
  const dto = plainToInstance(cls, plain);
  const errors = await validate(dto, PIPE_OPTIONS);
  return { dto, errors };
}

const failedProperties = (errors: ValidationError[]) => errors.map((e) => e.property).sort();

describe('ServiceOrderQueryDto priority filter', () => {
  it('offers exactly the four job card priorities', () => {
    expect(PRIORITIES).toEqual(['LOW', 'NORMAL', 'HIGH', 'URGENT']);
  });

  it.each(PRIORITIES)('accepts ?priority=%s', async (priority) => {
    const { dto, errors } = await check(ServiceOrderQueryDto, { priority });
    expect(errors).toEqual([]);
    expect(dto.priority).toBe(priority);
  });

  it('is optional: no priority means no filter', async () => {
    const { dto, errors } = await check(ServiceOrderQueryDto, {});
    expect(errors).toEqual([]);
    expect(dto.priority).toBeUndefined();
    expect(dto.page).toBe(1);
    expect(dto.limit).toBe(10);
  });

  it.each([
    ['an unknown priority', 'CRITICAL'],
    ['lower case (the filter is case-sensitive)', 'urgent'],
    ['mixed case', 'Urgent'],
    ['surrounding spaces (not trimmed)', ' HIGH '],
    ['an empty value (only a missing value is optional)', ''],
    ['a repeated parameter', ['HIGH', 'LOW']],
  ])('rejects %s', async (_label, priority) => {
    const { errors } = await check(ServiceOrderQueryDto, { priority });
    expect(failedProperties(errors)).toEqual(['priority']);
    expect(Object.keys(errors[0].constraints ?? {})).toEqual(['isIn']);
    expect(errors[0].constraints?.isIn).toContain('LOW, NORMAL, HIGH, URGENT');
  });

  it('combines with a comma-separated status list and the other filters', async () => {
    const { dto, errors } = await check(ServiceOrderQueryDto, {
      priority: 'URGENT',
      status: 'IN_PROGRESS, ON_HOLD',
      mechanicId: '6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f',
      search: '  TS09  ',
      page: '2',
      limit: '25',
    });
    expect(errors).toEqual([]);
    expect(dto).toMatchObject({
      priority: 'URGENT',
      status: ['IN_PROGRESS', 'ON_HOLD'],
      mechanicId: '6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f',
      search: 'TS09',
      page: 2,
      limit: 25,
    });
  });

  it('accepts repeated status parameters alongside a priority', async () => {
    const { dto, errors } = await check(ServiceOrderQueryDto, { priority: 'LOW', status: ['PENDING', 'INSPECTION'] });
    expect(errors).toEqual([]);
    expect(dto.status).toEqual(['PENDING', 'INSPECTION']);
    expect(dto.priority).toBe('LOW');
  });

  it('reports a bad status and a bad priority separately', async () => {
    const both = await check(ServiceOrderQueryDto, { priority: 'SOON', status: 'IN_PROGRESS,FINISHED' });
    expect(failedProperties(both.errors)).toEqual(['priority', 'status']);

    const statusOnly = await check(ServiceOrderQueryDto, { priority: 'HIGH', status: 'FINISHED' });
    expect(failedProperties(statusOnly.errors)).toEqual(['status']);
  });

  it('rejects unknown query parameters next to a valid priority', async () => {
    const { errors } = await check(ServiceOrderQueryDto, { priority: 'HIGH', urgency: 'HIGH' });
    expect(failedProperties(errors)).toEqual(['urgency']);
  });
});

describe('priority on job card writes uses the same list', () => {
  const VEHICLE_ID = '0b9a8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d';

  it('walk-in check-in accepts every priority and leaves it optional', async () => {
    for (const priority of PRIORITIES) {
      const { errors } = await check(createServiceOrderDto, { vehicleId: VEHICLE_ID, complaint: 'Brake noise', priority });
      expect(errors).toEqual([]);
    }
    const { dto, errors } = await check(createServiceOrderDto, { vehicleId: VEHICLE_ID, complaint: 'Brake noise' });
    expect(errors).toEqual([]);
    expect(dto.priority).toBeUndefined();
  });

  it('walk-in check-in and job card edits reject a priority outside the list', async () => {
    const walkIn = await check(createServiceOrderDto, { vehicleId: VEHICLE_ID, complaint: 'Brake noise', priority: 'CRITICAL' });
    expect(failedProperties(walkIn.errors)).toEqual(['priority']);

    const edit = await check(updateServiceOrderDto, { priority: 'high' });
    expect(failedProperties(edit.errors)).toEqual(['priority']);
    expect((await check(updateServiceOrderDto, { priority: 'HIGH' })).errors).toEqual([]);
  });
});
