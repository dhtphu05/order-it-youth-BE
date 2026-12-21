import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PrismaService } from '../prisma/prisma.service';
import { TeamOrdersController } from '../team/team-orders.controller';
import { TeamOrdersService } from '../team/team-orders.service';
import { TeamOrderPaymentService } from '../team/team-order-payment.service';
import { TeamShipmentsController } from '../team/team-shipments.controller';
import { TeamShipmentsService } from '../team/team-shipments.service';
import { AdminOrdersController } from '../admin/orders/admin-orders.controller';
import { AdminOrdersService } from '../admin/orders/admin-orders.service';
import { TeamWarehouseController } from '../admin/warehouse/team-warehouse-controller';
import { TeamWarehouseReadService } from '../admin/warehouse/team-warehouse-read.service';
import { TeamWarehouseCommands } from '../admin/warehouse/team-warehouse-commands.service';

const subject = '771188b2-223b-47f0-b6cd-e416b97aa82d';
const teamId = '35563659-711b-42d0-9997-abdd35c005f0';
const syntheticSecret = 'order-payment-filter-local-test-only';
const list = () => jest.fn().mockResolvedValue({ data: [], total: 0 });
const team = { listOrdersForTeams: list() };
const shipments = { listMyShipments: list(), listUnassignedOrdersForTeams: list() };
const admin = { list: list(), exportOrders: jest.fn().mockResolvedValue(Buffer.from('workbook')) };
const warehouse = { mine: list(), orders: list(), requireMembership: jest.fn().mockResolvedValue(undefined) };
const prisma = {
  users: { findUnique: jest.fn() },
  team_members: { findMany: jest.fn() },
};
const routes = [
  { route: '/api/team/orders', action: team.listOrdersForTeams },
  { route: '/api/team/my-shipments', action: shipments.listMyShipments },
  { route: '/api/team/shipments/unassigned', action: shipments.listUnassignedOrdersForTeams },
  { route: '/api/admin/orders', action: admin.list },
  { route: '/api/team/warehouse/mine', action: warehouse.mine },
  { route: '/api/team/warehouse/orders', action: warehouse.orders },
];

describe('payment preference filters at HTTP boundaries', () => {
  let app: INestApplication;
  let previousSecret: string | undefined;
  const authorization = `Bearer ${new JwtService({ secret: syntheticSecret }).sign({ sub: subject, role: 'ADMIN' })}`;

  beforeAll(async () => {
    previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = syntheticSecret;
    const module = await Test.createTestingModule({
      controllers: [TeamOrdersController, TeamShipmentsController, AdminOrdersController, TeamWarehouseController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: TeamOrdersService, useValue: team },
        { provide: TeamShipmentsService, useValue: shipments },
        { provide: TeamOrderPaymentService, useValue: {} },
        { provide: AdminOrdersService, useValue: admin },
        { provide: TeamWarehouseReadService, useValue: warehouse },
        { provide: TeamWarehouseCommands, useValue: {} },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.users.findUnique.mockResolvedValue({ id: subject, role: 'STAFF' });
    prisma.team_members.findMany.mockResolvedValue([{ team_id: teamId, role: 'MANAGER' }]);
  });

  it('exports Excel only for administrators and validates the query', async () => {
    const route = '/api/admin/orders/export.xlsx';
    await request(app.getHttpServer()).get(route).expect(401);
    await request(app.getHttpServer()).get(route)
      .set('Authorization', authorization).expect(403);

    prisma.users.findUnique.mockResolvedValue({ id: subject, role: 'ADMIN' });
    await request(app.getHttpServer()).get(route).set('Authorization', authorization)
      .query({ paymentMethod: 'VIETQR' }).expect(400);
    expect(admin.exportOrders).not.toHaveBeenCalled();

    await request(app.getHttpServer()).get(route).set('Authorization', authorization)
      .query({ paymentMethod: 'CASH', q: 'ABC', deliveryStatus: 'DELIVERED' })
      .expect('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .expect('Content-Disposition', /attachment;.*\.xlsx/)
      .expect('Cache-Control', 'private, no-store')
      .expect(200);
    expect(admin.exportOrders).toHaveBeenCalledTimes(1);
    expect(admin.exportOrders).toHaveBeenCalledWith(expect.objectContaining({
      paymentMethod: 'CASH', q: 'ABC', deliveryStatus: 'DELIVERED',
    }));
  });

  describe.each(routes)('$route', ({ route, action }) => {
    it.each(['CASH', 'TRANSFER'])('forwards validated %s without dropping it under the whitelist', async (paymentMethod) => {
      if (route === '/api/admin/orders') prisma.users.findUnique.mockResolvedValue({ id: subject, role: 'ADMIN' });
      const response = await request(app.getHttpServer()).get(route).set('Authorization', authorization)
        .query({ teamId, paymentMethod, page: '2', limit: '10' });
      expect({ status: response.status, body: response.body, text: response.text, headers: response.headers }).toMatchObject({ status: 200 });
      expect(action).toHaveBeenCalledTimes(1);
      expect(action.mock.calls[0]).toEqual(expect.arrayContaining([
        expect.objectContaining({ paymentMethod, page: 2, limit: 10 }),
      ]));
    });

    it.each(['VIETQR', ['CASH', 'TRANSFER']])('rejects invalid query %p before list access', async (paymentMethod) => {
      if (route === '/api/admin/orders') prisma.users.findUnique.mockResolvedValue({ id: subject, role: 'ADMIN' });
      await request(app.getHttpServer()).get(route).set('Authorization', authorization)
        .query({ teamId, paymentMethod }).expect(400);
      expect(action).not.toHaveBeenCalled();
    });

    it('keeps filtered lists authenticated', async () => {
      await request(app.getHttpServer()).get(route).query({ teamId, paymentMethod: 'CASH' }).expect(401);
      expect(action).not.toHaveBeenCalled();
    });
  });

  it('keeps admin filters unavailable to a staff account even with a stale ADMIN JWT claim', async () => {
    await request(app.getHttpServer()).get('/api/admin/orders').set('Authorization', authorization)
      .query({ paymentMethod: 'TRANSFER' }).expect(403);
    expect(admin.list).not.toHaveBeenCalled();
  });
});
