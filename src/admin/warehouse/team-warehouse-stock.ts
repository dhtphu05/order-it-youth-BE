import { createHash } from 'node:crypto';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

type Transaction = Prisma.TransactionClient;
export const paidRefusalPrefix = 'Khách từ chối nhận · ';
export const paidRefusalAudit = { entity: 'ORDER', action: 'TEAM_WAREHOUSE_PAID_REFUSAL' };

export function paidRefusalDetails(details: Prisma.JsonValue) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
  const { reason, deliveryAttempts } = details;
  return typeof reason === 'string' && typeof deliveryAttempts === 'number'
    ? { reason, deliveryAttempts }
    : null;
}

export type WarehouseOwner = { team_id: string; leader_id: string };
export type Recovery = { variantId: string; good: number; damaged: number };

export function allocationForLine(quantity: number, available: number) {
  const reused = Math.min(quantity, available);
  return {
    central_qty: quantity - reused,
    leader_qty: reused,
    team_allocated_qty: reused,
  };
}

export function cancelLine(line: { central_qty: number; leader_qty: number }) {
  return {
    central_qty: 0,
    released_central_qty: { increment: line.central_qty },
    leader_qty: 0,
    recovered_good_qty: { increment: line.leader_qty },
  };
}

export function applyRecovery(
  held: number,
  counts: Pick<Recovery, 'good' | 'damaged'>,
) {
  const total = counts.good + counts.damaged;
  if (total < 1 || total > held) {
    throw new ConflictException(
      'Số lượng thu hồi vượt quá hàng TNV đang giữ hoặc bằng 0.',
    );
  }
  return {
    volunteer_qty: { decrement: total },
    recovered_good_qty: { increment: counts.good },
    recovered_damaged_qty: { increment: counts.damaged },
  };
}

export async function lockWarehouseOrders(tx: Transaction, ids: string[]) {
  await tx.$queryRaw`
    SELECT id
    FROM orders
    WHERE id IN (
      SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)
    )
    ORDER BY id FOR UPDATE
  `;
}

// Stock may be absent prior to the first recovery, so locking only an existing
// stock row cannot serialize the first receipt with a competing allocation.
export async function lockTeamStock(tx: Transaction, owner: WarehouseOwner) {
  const lockKey = `warehouse:${owner.team_id.toLowerCase()}:${owner.leader_id.toLowerCase()}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
}

export function lockSupplyTeam(tx: Transaction, teamId: string) {
  const key = `warehouse-supply:${teamId.toLowerCase()}`;
  return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

export async function lockMember(
  tx: Transaction,
  teamId: string,
  userId: string,
  leader = false,
) {
  const [member] = await tx.$queryRaw<
    {
      role: string;
      team_name: string;
      full_name: string;
      phone: string | null;
    }[]
  >`
    SELECT m.role, t.name AS team_name, u.full_name, u.phone
    FROM team_members m
    JOIN teams t ON t.id = m.team_id
    JOIN users u ON u.id = m.user_id
    WHERE m.team_id = ${teamId}::uuid AND u.id = ${userId}::uuid
      AND t.is_active AND u.role = 'STAFF'
      AND m.role IN ('MANAGER', 'STAFF')
    FOR SHARE OF m, t, u
  `;
  if (!member || (leader && member.role !== 'MANAGER')) {
    throw new ForbiddenException(
      leader
        ? 'Tài khoản không phải trưởng nhóm của đội này.'
        : 'TNV không còn thuộc đội này.',
    );
  }
  return member;
}

export async function addTeamStock(
  tx: Transaction,
  owner: WarehouseOwner,
  variantId: string,
  good: number,
  damaged: number,
) {
  await tx.warehouse_team_stock.upsert({
    where: {
      team_id_leader_id_variant_id: { ...owner, variant_id: variantId },
    },
    create: {
      ...owner,
      variant_id: variantId,
      good_qty: good,
      damaged_qty: damaged,
    },
    update: {
      good_qty: { increment: good },
      damaged_qty: { increment: damaged },
    },
  });
}

export async function releaseCentralStock(
  tx: Transaction,
  quantities: ReadonlyMap<string, number>,
  reason: string,
) {
  for (const [variantId, quantity] of [...quantities].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (!quantity) continue;
    await tx.product_variants.update({
      where: { id: variantId },
      data: { stock: { increment: quantity } },
    });
    await tx.stock_movements.create({
      data: { variant_id: variantId, kind: 'RETURN', quantity, reason },
    });
  }
}

export async function registerWarehouseRequest(
  tx: Transaction,
  scope: string,
  key: string,
  details: Prisma.InputJsonValue,
) {
  const hash = createHash('sha256')
    .update(JSON.stringify(details))
    .digest('hex');
  const old = await tx.idempotency_keys.findUnique({
    where: { scope_key: { scope, key } },
  });
  if (old) {
    if (old.request_hash !== hash) {
      throw new ConflictException(
        'Yêu cầu này đã được dùng với số lượng khác.',
      );
    }
    return false;
  }
  await tx.idempotency_keys.create({
    data: { scope, key, request_hash: hash },
  });
  return true;
}

export function auditWarehouse(
  tx: Transaction,
  actorId: string,
  action: string,
  entityId: string,
  details: Prisma.InputJsonObject,
  entity = 'ORDER',
) {
  return tx.audit_logs.create({
    data: {
      actor_user_id: actorId,
      action,
      entity,
      entity_id: entityId,
      details,
    },
  });
}
