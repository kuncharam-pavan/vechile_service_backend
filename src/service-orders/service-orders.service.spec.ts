import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import type { AuthUser } from '../common/permissions.js';
import { ServiceOrderQueryDto } from './DTO/service-order.dto.js';
import { ServiceOrdersService } from './service-orders.service.js';

const advisor: AuthUser = { userId: 'u-sa', email: 'sa@shop.test', name: 'Advisor', role: 'SERVICE_ADVISOR', mechanicId: null };
const mechanic: AuthUser = { userId: 'u-m1', email: 'm1@shop.test', name: 'Ravi', role: 'MECHANIC', mechanicId: 'mech-1' };
const unlinkedMechanic: AuthUser = { ...mechanic, userId: 'u-m9', mechanicId: null };

/** Query values arrive as strings, exactly as the ValidationPipe would transform them. */
const query = (plain: Record<string, unknown>) => plainToInstance(ServiceOrderQueryDto, plain);

function setup(rows: unknown[] = [], total = rows.length) {
  const prisma = {
    serviceOrder: {
      findMany: vi.fn().mockResolvedValue(rows),
      count: vi.fn().mockResolvedValue(total),
    },
    $transaction: vi.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  const unused = {} as never;
  const service = new ServiceOrdersService(prisma as never, unused, unused, unused, unused, unused);
  /** The where clause used for the page, after checking the count used the same one. */
  const where = () => {
    const findArgs = prisma.serviceOrder.findMany.mock.calls[0][0] as { where: { AND: [object, Record<string, unknown>] } };
    const countArgs = prisma.serviceOrder.count.mock.calls[0][0] as { where: unknown };
    expect(countArgs.where).toEqual(findArgs.where);
    return findArgs.where;
  };
  return { prisma, service, where };
}

describe('ServiceOrdersService.getAllOrders priority filter', () => {
  it('filters office staff lists by priority without any job scope', async () => {
    const { service, where } = setup([{ id: 'job-1', priority: 'URGENT' }], 1);

    const result = await service.getAllOrders(advisor, query({ priority: 'URGENT' }));

    const { AND } = where();
    expect(AND[0]).toEqual({});
    expect(AND[1]).toMatchObject({ priority: 'URGENT' });
    expect(AND[1]).not.toHaveProperty('status');
    expect(result).toEqual({
      data: [{ id: 'job-1', priority: 'URGENT' }],
      meta: { total: 1, page: 1, limit: 10, totalPages: 1 },
    });
  });

  it("keeps a technician to their own jobs while filtering by priority", async () => {
    const { service, where } = setup();

    await service.getAllOrders(mechanic, query({ priority: 'HIGH', mechanicId: '6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f' }));

    const { AND } = where();
    // The scope is a separate AND branch, so a mechanicId filter cannot widen it.
    expect(AND[0]).toEqual({ mechanicId: 'mech-1' });
    expect(AND[1]).toMatchObject({ priority: 'HIGH', mechanicId: '6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f' });
  });

  it('shows a technician login without a technician profile nothing, whatever the priority', async () => {
    const { service, where } = setup();

    await service.getAllOrders(unlinkedMechanic, query({ priority: 'LOW' }));

    expect(where().AND[0]).toEqual({ id: { in: [] } });
  });

  it('combines the priority with a status list, search and paging', async () => {
    const { prisma, service, where } = setup([], 42);

    const result = await service.getAllOrders(
      advisor,
      query({ priority: 'NORMAL', status: 'IN_PROGRESS,ON_HOLD', search: 'TS 09', page: '3', limit: '20', sortOrder: 'asc' }),
    );

    const { AND } = where();
    expect(AND[1]).toMatchObject({ priority: 'NORMAL', status: { in: ['IN_PROGRESS', 'ON_HOLD'] } });
    expect(AND[1].OR).toEqual(expect.arrayContaining([{ vehicle: { registrationNumber: { contains: 'TS09', mode: 'insensitive' } } }]));
    expect(prisma.serviceOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { createdAt: 'asc' }, skip: 40, take: 20 }),
    );
    expect(result.meta).toEqual({ total: 42, page: 3, limit: 20, totalPages: 3 });
  });

  it('applies no priority condition when the filter is not given', async () => {
    const { service, where } = setup();

    await service.getAllOrders(advisor, query({ status: 'PENDING' }));

    const { AND } = where();
    expect(AND[1].priority).toBeUndefined();
    expect(AND[1].status).toEqual({ in: ['PENDING'] });
  });
});
