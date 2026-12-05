import {
  BadRequestException,
  INestApplication,
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../prisma/prisma.service';
import { SalesLeaderboardController } from './sales-leaderboard.controller';
import { SalesLeaderboardService } from './sales-leaderboard.service';

const userId = '11111111-1111-4111-8111-111111111111';
const teamId = '22222222-2222-4222-8222-222222222222';
const otherTeamId = '33333333-3333-4333-8333-333333333333';
const TEST_JWT_SECRET = 'sales-leaderboard-http-test-secret';
const authorization = (role = 'STAFF', subject = userId) => {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString(
    'base64url',
  );
  const payload = Buffer.from(
    JSON.stringify({
      sub: subject,
      role,
      exp: Math.floor(Date.now() / 1000) + 300,
    }),
  ).toString('base64url');
  const signature = createHmac('sha256', TEST_JWT_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `Bearer ${header}.${payload}.${signature}`;
};

const responseBody = (role: string = 'STAFF', selectedTeamId = teamId) => ({
  scope: {
    kind: role === 'ADMIN' ? 'campaign' : 'team',
    teamId: role === 'ADMIN' ? null : selectedTeamId,
  },
  availableTeams: (role === 'ADMIN'
    ? [teamId, otherTeamId]
    : [selectedTeamId]
  ).map((id) => ({
    id,
    code: id === teamId ? 'TEAM-1' : 'TEAM-2',
    name: id === teamId ? 'Đội Một' : 'Đội Hai',
    isActive: true,
  })),
  period: { from: null, to: null, dateBasis: 'created_at' },
  filters: {
    teamId: role === 'ADMIN' ? null : selectedTeamId,
    includeDemo: true,
  },
  summary: {
    revenueVnd: 30000,
    paidOrders: 1,
    demoPaidOrders: 0,
    volunteerCount: 1,
    teamCount: 1,
    unattributedPaidOrders: 0,
    unattributedRevenueVnd: 0,
    unassignedTeamPaidOrders: 0,
    unassignedTeamRevenueVnd: 0,
  },
  volunteers: [
    {
      userId,
      name: 'Người bán',
      rank: 1,
      revenueVnd: 30000,
      paidOrders: 1,
      demoPaidOrders: 0,
      teams: [
        {
          id: selectedTeamId,
          code: selectedTeamId === teamId ? 'TEAM-1' : 'TEAM-2',
          name: selectedTeamId === teamId ? 'Đội Một' : 'Đội Hai',
          isActive: true,
          isCurrentMember: false,
          revenueVnd: 30000,
          paidOrders: 1,
        },
      ],
    },
  ],
  teams: [
    {
      id: selectedTeamId,
      code: selectedTeamId === teamId ? 'TEAM-1' : 'TEAM-2',
      name: selectedTeamId === teamId ? 'Đội Một' : 'Đội Hai',
      isActive: true,
      rank: 1,
      revenueVnd: 30000,
      paidOrders: 1,
      demoPaidOrders: 0,
      volunteerCount: 1,
    },
  ],
});

describe('Sales leaderboard HTTP boundary', () => {
  let app: INestApplication;
  let previousSecret: string | undefined;
  const service = { getSalesLeaderboard: jest.fn() };
  // Only live identity is loaded at the guard boundary. Team authorization
  // and response scoping are delegated to the service in its SQL snapshot.
  const prisma = { users: { findUnique: jest.fn() } };

  beforeAll(async () => {
    previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    const module = await Test.createTestingModule({
      controllers: [SalesLeaderboardController],
      providers: [
        { provide: SalesLeaderboardService, useValue: service },
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.users.findUnique.mockResolvedValue({
      id: userId,
      full_name: 'Người dùng',
      email: 'private@example.test',
      phone: '0901234567',
      role: 'STAFF',
    });
    service.getSalesLeaderboard.mockResolvedValue(responseBody());
  });

  it('documents the authenticated camelCase response and optional demo filter in Swagger', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .addBearerAuth(
          { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
          'admin-jwt',
        )
        .build(),
    );
    const operation = document.paths['/api/leaderboard/sales'].get;
    expect(operation).toMatchObject({
      security: [{ 'admin-jwt': [] }],
      responses: {
        '200': {
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/SalesLeaderboardResponseDto',
              },
            },
          },
        },
      },
    });
    expect(operation?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'includeDemo',
          in: 'query',
          required: false,
          schema: expect.objectContaining({ type: 'boolean', default: true }),
        }),
      ]),
    );
    expect(
      document.components?.schemas?.SalesLeaderboardResponseDto,
    ).toMatchObject({
      properties: {
        scope: expect.any(Object),
        availableTeams: expect.any(Object),
        period: expect.any(Object),
        filters: expect.any(Object),
        summary: expect.any(Object),
        volunteers: expect.any(Object),
        teams: expect.any(Object),
      },
    });
    expect(
      document.components?.schemas?.SalesLeaderboardVolunteerDto,
    ).toMatchObject({
      properties: {
        userId: expect.any(Object),
        rank: expect.objectContaining({ nullable: true }),
        demoPaidOrders: expect.any(Object),
        teams: expect.any(Object),
      },
    });
    expect(JSON.stringify(document.components?.schemas)).not.toContain(
      'quantity',
    );
  });

  it('requires authentication before querying the leaderboard', async () => {
    await request(app.getHttpServer())
      .get('/api/leaderboard/sales')
      .expect(401);
    expect(service.getSalesLeaderboard).not.toHaveBeenCalled();
    expect(prisma.users.findUnique).not.toHaveBeenCalled();
  });

  it.each(['ADMIN', 'STAFF'])(
    'forwards live %s access and returns the service-enforced scope without caching',
    async (role) => {
      prisma.users.findUnique.mockResolvedValue({
        id: userId,
        full_name: 'Người dùng',
        role,
      });
      service.getSalesLeaderboard.mockResolvedValueOnce(responseBody(role));
      const response = await request(app.getHttpServer())
        .get('/api/leaderboard/sales')
        .set('Authorization', authorization(role))
        .expect(200);
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(service.getSalesLeaderboard).toHaveBeenCalledWith(
        expect.objectContaining({ includeDemo: true }),
        { id: userId, role },
      );
      expect(response.body).toEqual(responseBody(role));
      expect(response.body.scope.kind).toBe(
        role === 'ADMIN' ? 'campaign' : 'team',
      );
    },
  );

  it('rejects a signed subject whose account no longer exists', async () => {
    prisma.users.findUnique.mockResolvedValue(null);
    await request(app.getHttpServer())
      .get('/api/leaderboard/sales')
      .set('Authorization', authorization())
      .expect(401);
    expect(service.getSalesLeaderboard).not.toHaveBeenCalled();
  });

  it('rejects an unsupported live account role even when the JWT claims ADMIN', async () => {
    prisma.users.findUnique.mockResolvedValue({ id: userId, role: 'VIEWER' });
    await request(app.getHttpServer())
      .get('/api/leaderboard/sales')
      .set('Authorization', authorization('ADMIN'))
      .expect(401);
    expect(service.getSalesLeaderboard).not.toHaveBeenCalled();
  });

  it('uses the current account role rather than stale JWT role claims', async () => {
    await request(app.getHttpServer())
      .get('/api/leaderboard/sales')
      .set('Authorization', authorization('VIEWER'))
      .expect(200);
    expect(service.getSalesLeaderboard).toHaveBeenCalledTimes(1);
  });

  it('does not let token or query claims override the live STAFF identity', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/leaderboard/sales')
      .query({ role: 'ADMIN', actorId: otherTeamId, userId: otherTeamId })
      .set('Authorization', authorization('ADMIN'))
      .expect(200);
    expect(service.getSalesLeaderboard).toHaveBeenCalledWith(
      expect.objectContaining({ includeDemo: true }),
      { id: userId, role: 'STAFF' },
    );
    const [query] = service.getSalesLeaderboard.mock.calls[0];
    expect(query).not.toHaveProperty('role');
    expect(query).not.toHaveProperty('actorId');
    expect(query).not.toHaveProperty('userId');
    expect(response.body.scope).toEqual({ kind: 'team', teamId });
    expect(response.body.availableTeams).toHaveLength(1);
    expect(JSON.stringify(response.body)).not.toContain(otherTeamId);
  });

  it('propagates a foreign-team rejection without returning leaderboard or selector data', async () => {
    service.getSalesLeaderboard.mockRejectedValueOnce(
      new ForbiddenException('Không có quyền xem đội này.'),
    );
    const response = await request(app.getHttpServer())
      .get('/api/leaderboard/sales')
      .query({ teamId: otherTeamId })
      .set('Authorization', authorization('ADMIN'))
      .expect(403);
    expect(service.getSalesLeaderboard).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: otherTeamId }),
      { id: userId, role: 'STAFF' },
    );
    expect(response.body).not.toHaveProperty('volunteers');
    expect(response.body).not.toHaveProperty('teams');
    expect(response.body).not.toHaveProperty('availableTeams');
  });

  it('propagates a STAFF account with no eligible membership as 403', async () => {
    service.getSalesLeaderboard.mockRejectedValueOnce(
      new ForbiddenException('Không có đội được phép xem.'),
    );
    await request(app.getHttpServer())
      .get('/api/leaderboard/sales')
      .set('Authorization', authorization())
      .expect(403);
    expect(service.getSalesLeaderboard).toHaveBeenCalledWith(
      expect.objectContaining({ includeDemo: true }),
      { id: userId, role: 'STAFF' },
    );
  });

  it('allows selecting one other owned team and returns only that selected team data', async () => {
    const body = responseBody('STAFF', otherTeamId);
    body.availableTeams = [
      { id: teamId, code: 'TEAM-1', name: 'Đội Một', isActive: true },
      { id: otherTeamId, code: 'TEAM-2', name: 'Đội Hai', isActive: true },
    ];
    service.getSalesLeaderboard.mockResolvedValueOnce(body);
    const response = await request(app.getHttpServer())
      .get('/api/leaderboard/sales')
      .query({ teamId: otherTeamId })
      .set('Authorization', authorization())
      .expect(200);
    expect(service.getSalesLeaderboard).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: otherTeamId }),
      { id: userId, role: 'STAFF' },
    );
    expect(response.body.scope).toEqual({ kind: 'team', teamId: otherTeamId });
    expect(response.body.teams.map((team: { id: string }) => team.id)).toEqual([
      otherTeamId,
    ]);
    expect(response.body.availableTeams).toHaveLength(2);
    for (const team of response.body.availableTeams) {
      expect(Object.keys(team).sort()).toEqual([
        'code',
        'id',
        'isActive',
        'name',
      ]);
    }
  });

  it('forwards valid ISO date bounds and UUID filters without coercing false to true', async () => {
    const query = {
      from: '2026-12-01T00:00:00+07:00',
      to: '2026-12-05T23:59:59+07:00',
      teamId,
      includeDemo: 'false',
    };
    await request(app.getHttpServer())
      .get('/api/leaderboard/sales')
      .query(query)
      .set('Authorization', authorization())
      .expect(200);
    expect(service.getSalesLeaderboard).toHaveBeenCalledWith(
      expect.objectContaining({ ...query, includeDemo: false }),
      { id: userId, role: 'STAFF' },
    );
  });

  it('accepts an explicit true demo filter', async () => {
    await request(app.getHttpServer())
      .get('/api/leaderboard/sales?includeDemo=true')
      .set('Authorization', authorization())
      .expect(200);
    expect(service.getSalesLeaderboard).toHaveBeenCalledWith(
      expect.objectContaining({ includeDemo: true }),
      { id: userId, role: 'STAFF' },
    );
  });

  it.each([
    'includeDemo=1',
    'includeDemo=0',
    'includeDemo=TRUE',
    'includeDemo=',
    'includeDemo=yes',
    'includeDemo=false&includeDemo=true',
    'teamId=invalid',
    'teamId=',
    'from=invalid',
    'from=2026-02-30',
    'to=2026-13-01',
    'to=',
    'from=2026-12-01%2012:00:00Z',
  ])('rejects invalid query %s before calling the service', async (query) => {
    await request(app.getHttpServer())
      .get(`/api/leaderboard/sales?${query}`)
      .set('Authorization', authorization())
      .expect(400);
    expect(service.getSalesLeaderboard).not.toHaveBeenCalled();
  });

  it.each([
    [400, new BadRequestException('Ngày bắt đầu phải trước ngày kết thúc.')],
    [404, new NotFoundException('Không tìm thấy đội.')],
    [403, new ForbiddenException('Không có quyền xem đội này.')],
  ] as const)(
    'propagates service errors with status %s',
    async (status, error) => {
      service.getSalesLeaderboard.mockRejectedValueOnce(error);
      await request(app.getHttpServer())
        .get('/api/leaderboard/sales')
        .set('Authorization', authorization())
        .expect(status);
    },
  );

  it('returns only the public leaderboard contract and never echoes private account data', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/leaderboard/sales')
      .set('Authorization', authorization())
      .expect(200);
    const serialized = JSON.stringify(response.body);
    expect(response.body).toEqual(responseBody());
    for (const privateField of [
      'password',
      'password_hash',
      'email',
      'phone',
      'username',
      'quantity',
    ]) {
      expect(serialized).not.toContain(privateField);
    }
    expect(serialized).not.toContain('private@example.test');
    expect(serialized).not.toContain('0901234567');
  });
});

describe('Sales leaderboard HTTP authorization with real service and mocked SQL', () => {
  let app: INestApplication;
  let previousSecret: string | undefined;
  const prisma = { users: { findUnique: jest.fn() }, $queryRaw: jest.fn() };
  const ownTeam = {
    id: teamId,
    code: 'TEAM-1',
    name: 'Đội riêng',
    isActive: true,
  };
  const foreignTeam = {
    id: otherTeamId,
    code: 'TEAM-2',
    name: 'Đội ngoài phạm vi',
    isActive: true,
  };
  const snapshot = () => ({
    actorExists: true,
    teamExists: true,
    effectiveTeamId: teamId as string | null,
    availableTeams: [ownTeam],
    teams: [ownTeam],
    people: [
      {
        userId,
        name: 'Thành viên đội riêng',
        email: 'NEVER-RETURN-EMAIL',
        phone: 'NEVER-RETURN-PHONE',
      },
    ],
    memberships: [{ userId, teamId }],
    currentMemberships: [{ userId, teamId }],
    sales: [
      {
        userId,
        teamId,
        revenueVnd: '50000',
        paidOrders: '2',
        demoPaidOrders: '0',
      },
    ],
  });

  beforeAll(async () => {
    previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    const module = await Test.createTestingModule({
      controllers: [SalesLeaderboardController],
      providers: [
        SalesLeaderboardService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.users.findUnique.mockResolvedValue({
      id: userId,
      full_name: 'Nhân viên',
      role: 'STAFF',
    });
    prisma.$queryRaw.mockResolvedValue([snapshot()]);
  });

  it('returns only the effective own team for STAFF even if the token claims ADMIN', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/leaderboard/sales')
      .set('Authorization', authorization('ADMIN'))
      .expect(200);
    expect(response.body.scope).toEqual({ kind: 'team', teamId });
    expect(response.body.filters.teamId).toBe(teamId);
    expect(response.body.summary.revenueVnd).toBe(50000);
    expect(response.body.teams.map((team: { id: string }) => team.id)).toEqual([
      teamId,
    ]);
    expect(response.body.availableTeams).toEqual([ownTeam]);
    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain(foreignTeam.name);
    expect(serialized).not.toContain(otherTeamId);
    expect(serialized).not.toContain('NEVER-RETURN-EMAIL');
    expect(serialized).not.toContain('NEVER-RETURN-PHONE');
  });

  it('rejects tampering with another team before serializing any leaderboard data', async () => {
    prisma.$queryRaw.mockResolvedValue([
      {
        ...snapshot(),
        effectiveTeamId: null,
        people: [],
        teams: [],
        memberships: [],
        currentMemberships: [],
        sales: [],
      },
    ]);
    const response = await request(app.getHttpServer())
      .get('/api/leaderboard/sales')
      .query({ teamId: otherTeamId })
      .set('Authorization', authorization('ADMIN'))
      .expect(403);
    for (const field of ['summary', 'volunteers', 'teams', 'availableTeams'])
      expect(response.body).not.toHaveProperty(field);
  });

  it('rejects STAFF without any eligible owned team', async () => {
    prisma.$queryRaw.mockResolvedValue([
      {
        ...snapshot(),
        effectiveTeamId: null,
        availableTeams: [],
        people: [],
        teams: [],
        memberships: [],
        currentMemberships: [],
        sales: [],
      },
    ]);
    await request(app.getHttpServer())
      .get('/api/leaderboard/sales')
      .set('Authorization', authorization())
      .expect(403);
  });

  it('allows a live ADMIN account to receive the global campaign scope', async () => {
    prisma.users.findUnique.mockResolvedValue({
      id: userId,
      full_name: 'Quản trị',
      role: 'ADMIN',
    });
    prisma.$queryRaw.mockResolvedValue([
      {
        ...snapshot(),
        effectiveTeamId: null,
        availableTeams: [ownTeam, foreignTeam],
        teams: [ownTeam, foreignTeam],
      },
    ]);
    const response = await request(app.getHttpServer())
      .get('/api/leaderboard/sales')
      .set('Authorization', authorization('STAFF'))
      .expect(200);
    expect(response.body.scope).toEqual({ kind: 'campaign', teamId: null });
    expect(response.body.availableTeams).toEqual([ownTeam, foreignTeam]);
    expect(response.body.teams.map((team: { id: string }) => team.id)).toEqual([
      teamId,
      otherTeamId,
    ]);
  });
});
