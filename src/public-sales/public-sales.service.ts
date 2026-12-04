import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHash, createHmac } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { OrdersService } from '../orders/orders.service';
import {
  IssuedSaleCodeDto,
  PublicSaleCheckoutDto,
  PublicSaleCheckoutResponseDto,
  RevokedSaleCodeDto,
  SaleCredentialListDto,
} from './public-sales.dto';

@Injectable()
export class PublicSalesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly orders: OrdersService,
  ) {}

  private hash(value: string) {
    const secret = this.config.get<string>('SALE_CODE_SECRET');
    if (!secret || secret.length < 32) {
      throw new ServiceUnavailableException({
        error_code: 'SALE_CODE_NOT_CONFIGURED',
        message: 'Chức năng mã TNV chưa được cấu hình.',
      });
    }
    return createHmac('sha256', secret).update(value).digest('hex');
  }

  async consumeAttempt(ip: string) {
    const keyHash = this.hash(`ip:${ip}`);
    const [row] = await this.prisma.$queryRaw<{ attempts: number }[]>`
      INSERT INTO sale_code_attempts (key_hash, window_start, attempts)
      VALUES (${keyHash}, CURRENT_TIMESTAMP, 1)
      ON CONFLICT (key_hash) DO UPDATE SET
        attempts = CASE WHEN sale_code_attempts.window_start > CURRENT_TIMESTAMP - INTERVAL '1 minute'
          THEN LEAST(sale_code_attempts.attempts + 1, 21) ELSE 1 END,
        window_start = CASE WHEN sale_code_attempts.window_start > CURRENT_TIMESTAMP - INTERVAL '1 minute'
          THEN sale_code_attempts.window_start ELSE CURRENT_TIMESTAMP END
      RETURNING attempts
    `;
    if (row.attempts > 20)
      throw new HttpException(
        {
          error_code: 'TOO_MANY_REQUESTS',
          message: 'Vui lòng đợi một phút rồi thử lại.',
        },
        429,
      );
  }

  async checkout(
    dto: PublicSaleCheckoutDto,
  ): Promise<PublicSaleCheckoutResponseDto> {
    const codeHash = this.hash(`code:${dto.seller_code}`);
    const credential = await this.prisma.sale_credentials.findUnique({
      where: { code_hash: codeHash },
      select: { member_id: true },
    });
    if (!credential)
      throw new ForbiddenException({
        error_code: 'SALE_CODE_INVALID',
        message: 'Mã TNV không hợp lệ hoặc đã ngừng hoạt động.',
      });
    const items = dto.items
      .map((item) => ({
        variant_id: item.variant_id ?? null,
        combo_id: item.combo_id ?? null,
        quantity: item.quantity,
        price_version: item.price_version,
        client_price_vnd: item.client_price_vnd ?? null,
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          member_id: credential.member_id,
          customer_name: dto.customer_name,
          items,
        }),
      )
      .digest('hex');
    const order = await this.orders.checkout(
      {
        full_name: dto.customer_name,
        items: dto.items,
        idem_key: dto.idem_key,
        idem_scope: 'public-sale:checkout',
      },
      { memberId: credential.member_id, codeHash, requestHash },
    );
    const sale = await this.prisma.public_sales.findFirstOrThrow({
      where: { order: { code: order.code } },
    });
    return {
      order,
      payment: await this.orders.getPaymentIntent(order.code),
      seller: { name: sale.seller_name, team_name: sale.team_name },
    };
  }

  async listCredentials(): Promise<SaleCredentialListDto> {
    const members = await this.prisma.team_members.findMany({
      where: { user: { role: 'STAFF' } },
      include: {
        user: true,
        team: true,
        sale_credentials: {
          orderBy: [
            { revoked_at: { sort: 'desc', nulls: 'first' } },
            { updated_at: 'desc' },
          ],
          take: 1,
        },
      },
      orderBy: { created_at: 'asc' },
    });
    const data: SaleCredentialListDto['data'] = members.map((member) => {
      const [credential] = member.sale_credentials;
      return {
        member_id: member.id,
        user_id: member.user_id,
        seller_name: member.user.full_name,
        team_id: member.team_id,
        team_name: member.team.name,
        team_active: member.team.is_active,
        status: !credential
          ? 'NOT_ISSUED'
          : credential.revoked_at
            ? 'REVOKED'
            : 'ACTIVE',
        updated_at: credential?.updated_at.toISOString() ?? null,
      };
    });
    return { data, total: data.length };
  }

  async rotate(memberId: string, code: string): Promise<IssuedSaleCodeDto> {
    const codeHash = this.hash(`code:${code}`);
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await this.prisma.$transaction(
          async (tx) => {
            const member = await tx.team_members.findUnique({
              where: { id: memberId },
              include: { team: true, user: true },
            });
            if (!member || member.user.role !== 'STAFF')
              throw new NotFoundException({
                error_code: 'TEAM_MEMBER_NOT_FOUND',
                message: 'Không tìm thấy TNV.',
              });
            if (!member.team.is_active)
              throw new ForbiddenException({
                error_code: 'TEAM_INACTIVE',
                message: 'Đội đã ngừng hoạt động.',
              });
            await tx.sale_credentials.updateMany({
              where: { member_id: memberId, revoked_at: null },
              data: { revoked_at: new Date() },
            });
            await tx.sale_credentials.create({
              data: { member_id: memberId, code_hash: codeHash },
            });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
        return { member_id: memberId, status: 'ACTIVE' };
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if (
            error.code === 'P2002' &&
            (await this.prisma.sale_credentials.findUnique({
              where: { code_hash: codeHash },
              select: { code_hash: true },
            }))
          ) {
            throw new ConflictException({
              error_code: 'SALE_CODE_TAKEN',
              message: 'Mã đã được dùng. Vui lòng sinh mã khác.',
            });
          }
          if (['P2002', 'P2034'].includes(error.code)) continue;
        }
        throw error;
      }
    }
    throw new ServiceUnavailableException({
      error_code: 'SALE_CODE_RETRY',
      message: 'Chưa cấp được mã. Vui lòng thử lại.',
    });
  }

  async revoke(memberId: string): Promise<RevokedSaleCodeDto> {
    const result = await this.prisma.sale_credentials.updateMany({
      where: { member_id: memberId, revoked_at: null },
      data: { revoked_at: new Date() },
    });
    if (
      !result.count &&
      !(await this.prisma.sale_credentials.findFirst({
        where: { member_id: memberId },
        select: { member_id: true },
      }))
    ) {
      throw new NotFoundException({
        error_code: 'SALE_CODE_NOT_FOUND',
        message: 'Thành viên chưa được cấp mã.',
      });
    }
    return { member_id: memberId, status: 'REVOKED' };
  }
}
