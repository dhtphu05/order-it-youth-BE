import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomInt } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type {
  IssuedSaleCodeDto,
  RevokedSaleCodeDto,
  SaleCredentialListDto,
} from './dto/sale-credential-response.dto';

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export type SaleSellerContext = {
  credentialId: string;
  credentialDigest: string;
  memberId: string;
  sellerUserId: string;
  sellerName: string;
  teamId: string;
  teamName: string;
};

@Injectable()
export class SaleCredentialsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private digest(code: string): string {
    const pepper = this.config.get<string>('SALE_CODE_PEPPER');
    if (!pepper || pepper.length < 32) {
      throw new ServiceUnavailableException({
        error_code: 'SALE_CODE_NOT_CONFIGURED',
        message: 'Chức năng mã bán hàng chưa được cấu hình.',
      });
    }
    return createHmac('sha256', pepper).update(code).digest('hex');
  }

  async resolve(code: string): Promise<SaleSellerContext> {
    const normalized = code.trim().toUpperCase();
    const digest = this.digest(normalized);
    const credential = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/.test(
      normalized,
    )
      ? await this.prisma.sale_credentials.findUnique({
          where: { code_digest: digest },
          include: { member: { include: { user: true, team: true } } },
        })
      : null;
    if (
      !credential ||
      credential.revoked_at ||
      !credential.member.team.is_active
    ) {
      throw new ForbiddenException({
        error_code: 'SALE_CODE_INVALID',
        message: 'Mã bán hàng không hợp lệ hoặc đã ngừng sử dụng.',
      });
    }
    return {
      credentialId: credential.id,
      credentialDigest: credential.code_digest,
      memberId: credential.team_member_id,
      sellerUserId: credential.member.user_id,
      sellerName: credential.member.user.full_name,
      teamId: credential.member.team_id,
      teamName: credential.member.team.name,
    };
  }

  async list(): Promise<SaleCredentialListDto> {
    const members = await this.prisma.team_members.findMany({
      include: { user: true, team: true, sale_credential: true },
      orderBy: { created_at: 'asc' },
    });
    const data: SaleCredentialListDto['data'] = members.map((member) => ({
      member_id: member.id,
      user_id: member.user_id,
      seller_name: member.user.full_name,
      team_id: member.team_id,
      team_name: member.team.name,
      team_active: member.team.is_active,
      status: !member.sale_credential
        ? 'NOT_ISSUED'
        : member.sale_credential.revoked_at
          ? 'REVOKED'
          : 'ACTIVE',
      updated_at: member.sale_credential?.updated_at.toISOString() ?? null,
    }));
    return { data, total: data.length };
  }

  async rotate(
    memberId: string,
    actorId: string | null,
  ): Promise<IssuedSaleCodeDto> {
    this.digest('configuration-check');
    const member = await this.prisma.team_members.findUnique({
      where: { id: memberId },
      include: { team: true, sale_credential: true },
    });
    if (!member)
      throw new NotFoundException({
        error_code: 'TEAM_MEMBER_NOT_FOUND',
        message: 'Không tìm thấy thành viên.',
      });
    if (!member.team.is_active)
      throw new BadRequestException({
        error_code: 'TEAM_INACTIVE',
        message: 'Đội đã ngừng hoạt động.',
      });

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const code = Array.from(
        { length: 5 },
        () => ALPHABET[randomInt(ALPHABET.length)],
      ).join('');
      const digest = this.digest(code);
      if (digest === member.sale_credential?.code_digest) continue;
      try {
        await this.prisma.$transaction(async (tx) => {
          await tx.sale_credentials.upsert({
            where: { team_member_id: memberId },
            create: { team_member_id: memberId, code_digest: digest },
            update: { code_digest: digest, revoked_at: null },
          });
          await tx.audit_logs.create({
            data: {
              actor_user_id: actorId,
              action: 'ROTATE_SALE_CODE',
              entity: 'TEAM_MEMBER',
              entity_id: memberId,
              details: { team_id: member.team_id },
            },
          });
        });
        return { member_id: memberId, code, status: 'ACTIVE' };
      } catch (error) {
        if (
          !(
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === 'P2002'
          )
        )
          throw error;
      }
    }
    throw new ServiceUnavailableException({
      error_code: 'SALE_CODE_RETRY',
      message: 'Chưa thể cấp mã. Vui lòng thử lại.',
    });
  }

  async revoke(
    memberId: string,
    actorId: string | null,
  ): Promise<RevokedSaleCodeDto> {
    const member = await this.prisma.team_members.findUnique({
      where: { id: memberId },
    });
    if (!member)
      throw new NotFoundException({
        error_code: 'TEAM_MEMBER_NOT_FOUND',
        message: 'Không tìm thấy thành viên.',
      });
    await this.prisma.$transaction(async (tx) => {
      await tx.sale_credentials.updateMany({
        where: { team_member_id: memberId, revoked_at: null },
        data: { revoked_at: new Date() },
      });
      await tx.audit_logs.create({
        data: {
          actor_user_id: actorId,
          action: 'REVOKE_SALE_CODE',
          entity: 'TEAM_MEMBER',
          entity_id: memberId,
        },
      });
    });
    return { member_id: memberId, status: 'REVOKED' };
  }
}
