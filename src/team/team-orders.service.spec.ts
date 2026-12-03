import { TeamOrdersService } from './team-orders.service';
import { PrismaService } from '../prisma/prisma.service';

describe('TeamOrdersService response contract', () => {
  it('preserves customer, referral, creation and shipment information for the team UI', async () => {
    const createdAt = new Date('2026-12-03T01:00:00Z');
    const shipment = { status: 'ASSIGNED', assigned_user_id: 'shipper-1', assigned_name: 'Người giao', assigned_phone: '0901234567' };
    const prisma = { orders: { findUnique: jest.fn().mockResolvedValue({
      code: 'OIY-1', created_by_user_id: 'creator-1', team_id: 'team-1', full_name: 'Khách', items: [{ title_snapshot: 'Áo IT', quantity: 1, unit_price_vnd: 100000, line_total_vnd: 100000 }],
      created_at: createdAt, address: 'Thủ Đức', note: 'Gọi trước', team_assignment_source: 'REFERRAL',
      team: { id: 'team-1', code: 'IT', name: 'Đội IT' }, shipment,
    }) } };
    const service = new TeamOrdersService(prisma as unknown as PrismaService);
    const response = await service.getOrderForTeams(['team-1'], 'OIY-1');
    expect(response).toMatchObject({ created_by_user_id: 'creator-1', created_at: createdAt, address: 'Thủ Đức', note: 'Gọi trước', referral_code: 'IT', shipment, items: [{ title: 'Áo IT', quantity: 1 }] });
  });
});
