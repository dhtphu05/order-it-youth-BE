import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Prisma,
  fulfillment_type,
  OrderStatus,
  payment_method,
  payment_status,
  team_assignment_source,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CheckoutOrderDto } from './dto/checkout-order.dto';

import { OrderResponseDto } from './dto/order-response.dto';
import { PaymentIntentResponseDto } from './dto/payment-intent-response.dto';
import { generateOrderCode } from './helpers/order-code.helper';
import { assertOrderNotDeleted } from './helpers/lock-payment-order.helper';
import { buildPublicSaleMemo } from './helpers/public-sale.helper';
import {
  buildVietQrPayload,
  generateVietQrPng,
  generateVietQrServicePng,
} from './helpers/vietqr.helper';
import type { SaleSellerContext } from '../public-sales/sale-credentials.service';
import { calculateComboUnitPrice } from '../products/helpers/combo-pricing.helper';

export type PublicSaleCheckoutContext = SaleSellerContext & {
  requestHash: string;
};

export type CheckoutCreatorContext = { userId: string };

type CheckoutCreator = {
  id: string;
  full_name: string;
  phone: string | null;
  role: 'ADMIN' | 'STAFF';
};

type VariantWithProduct = Prisma.product_variantsGetPayload<{
  include: { product: true };
}>;

type ComboWithComponents = Prisma.combosGetPayload<{
  include: {
    components: { include: { variant: { include: { product: true } } } };
  };
}>;

type OrderWithItems = Prisma.ordersGetPayload<{ include: { items: true } }>;

type ComputedItem = {
  variantId?: string;
  comboId?: string;
  title: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
  componentSnapshot?: unknown;
};

type VariantRequirement = {
  variant: VariantWithProduct;
  quantity: number;
};

type PriceChangeDetail =
  | {
      variant_id: string;
      old_price_vnd: number | null;
      new_price_vnd: number;
    }
  | {
      combo_id: string;
      old_unit_price_vnd: number | null;
      new_unit_price_vnd: number;
    };

type StockIssueDetail = {
  variant_id: string;
  requested_qty: number;
  available_stock: number;
};

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async checkout(
    dto: CheckoutOrderDto,
    publicSale?: PublicSaleCheckoutContext,
    creatorContext?: CheckoutCreatorContext,
    publicCodeAttempt = 0,
  ): Promise<OrderResponseDto> {
    if (
      !publicSale &&
      (dto.idem_scope === 'public-sale' ||
        dto.idem_scope.startsWith('public-sale:'))
    ) {
      throw new BadRequestException(
        this.buildErrorPayload(
          'INVALID_IDEMPOTENCY_SCOPE',
          'Invalid checkout scope.',
        ),
      );
    }
    const creatorId = publicSale?.sellerUserId ?? creatorContext?.userId;
    if (!creatorId) throw new UnauthorizedException('CHECKOUT_LOGIN_REQUIRED');
    if (publicSale) {
      const account = this.getPaymentAccountConfig();
      const bankBin = this.getQrBankBin(true)!;
      try {
        buildVietQrPayload({
          bankBin,
          accountNo: account.accountNo,
          amount: 1,
          transferContent: 'validation',
        });
      } catch {
        throw new ServiceUnavailableException(
          this.buildErrorPayload(
            'CONFIG_PAYMENT_ACCOUNT_INVALID',
            'Tài khoản nhận tiền chưa được cấu hình hợp lệ cho VietQR.',
          ),
        );
      }
      buildPublicSaleMemo(dto.full_name ?? '', 'ABC234');
    }
    const existed = await this.prisma.idempotency_keys.findFirst({
      where: { scope: dto.idem_scope, key: dto.idem_key },
    });

    this.ensureRequestMatches(existed?.request_hash, publicSale);

    if (existed?.order_code) {
      const order = await this.prisma.orders.findFirst({
        where: { code: existed.order_code },
        include: { items: true },
      });
      if (order) {
        this.validateReplayCreator(order, creatorId, publicSale);
        assertOrderNotDeleted(order);
        return this.toOrderResponse(order);
      }
    }

    if (existed) {
      throw new ConflictException(
        this.buildErrorPayload(
          'IDEMPOTENCY_IN_PROGRESS',
          'Checkout request with this key is already being processed. Please retry later.',
        ),
      );
    }

    const variantIds = dto.items
      .filter((item) => item.variant_id)
      .map((item) => item.variant_id as string);
    const comboIds = dto.items
      .filter((item) => item.combo_id)
      .map((item) => item.combo_id as string);

    const [variants, combos] = await Promise.all([
      variantIds.length
        ? this.prisma.product_variants.findMany({
            where: { id: { in: variantIds } },
            include: { product: true },
          })
        : [],
      comboIds.length
        ? this.prisma.combos.findMany({
            where: { id: { in: comboIds } },
            include: {
              components: {
                include: { variant: { include: { product: true } } },
              },
            },
          })
        : [],
    ]);

    const variantMap = new Map<string, VariantWithProduct>(
      variants.map(
        (variant) => [variant.id, variant] as [string, VariantWithProduct],
      ),
    );
    const comboMap = new Map<string, ComboWithComponents>(
      combos.map((combo) => [combo.id, combo] as [string, ComboWithComponents]),
    );

    const priceChangeItems: PriceChangeDetail[] = [];
    const variantRequirements = new Map<string, VariantRequirement>();
    const computedItems: ComputedItem[] = [];

    for (const item of dto.items) {
      if (item.variant_id) {
        const variant = variantMap.get(item.variant_id);
        if (!variant) {
          throw new BadRequestException(
            this.buildErrorPayload(
              'INVALID_VARIANT',
              'Biến thể sản phẩm không tồn tại hoặc không khả dụng.',
            ),
          );
        }

        if (BigInt(item.price_version) !== variant.price_version) {
          priceChangeItems.push({
            variant_id: variant.id,
            old_price_vnd: item.client_price_vnd ?? null,
            new_price_vnd: variant.price_vnd,
          });
          continue;
        }

        computedItems.push(this.buildVariantItem(variant, item.quantity));
        this.accumulateVariantRequirement(
          variantRequirements,
          variant,
          item.quantity,
        );
        continue;
      }

      const combo = comboMap.get(item.combo_id as string);
      if (!combo || !combo.is_active) {
        throw new BadRequestException(
          this.buildErrorPayload('INVALID_COMBO', 'Combo không khả dụng.'),
        );
      }

      const comboPricing = this.buildComboPricingData(combo);

      if (
        BigInt(item.price_version) !== combo.price_version ||
        (publicSale && item.client_price_vnd !== comboPricing.unitPrice)
      ) {
        priceChangeItems.push({
          combo_id: combo.id,
          old_unit_price_vnd: item.client_price_vnd ?? null,
          new_unit_price_vnd: comboPricing.unitPrice,
        });
        continue;
      }

      computedItems.push({
        comboId: combo.id,
        title: combo.name,
        unitPrice: comboPricing.unitPrice,
        quantity: item.quantity,
        lineTotal: comboPricing.unitPrice * item.quantity,
        componentSnapshot: comboPricing.componentSnapshot,
      });

      for (const component of combo.components) {
        const componentVariant = component.variant as VariantWithProduct;
        const requiredQty = item.quantity * component.quantity;
        this.accumulateVariantRequirement(
          variantRequirements,
          componentVariant,
          requiredQty,
        );
      }
    }

    if (priceChangeItems.length) {
      this.throwPriceChanged(priceChangeItems);
    }

    if (!computedItems.length) {
      throw new BadRequestException(
        this.buildErrorPayload(
          'NO_VALID_ITEMS',
          'Giỏ hàng không có sản phẩm hợp lệ.',
        ),
      );
    }

    const stockIssues = this.detectStockIssues(variantRequirements);
    if (stockIssues.length && !publicSale) {
      this.throwOutOfStock(stockIssues);
    }

    const subtotal = computedItems.reduce(
      (sum, item) => sum + item.lineTotal,
      0,
    );
    if (
      publicSale &&
      (!Number.isSafeInteger(subtotal) || subtotal < 1 || subtotal > 2147483647)
    ) {
      throw new BadRequestException(
        this.buildErrorPayload(
          'INVALID_ORDER_TOTAL',
          'Tổng đơn hàng cần lớn hơn 0 và nằm trong giới hạn thanh toán.',
        ),
      );
    }
    const totalQuantity = computedItems.reduce(
      (sum, item) => sum + item.quantity,
      0,
    );
    if (
      publicSale &&
      (!Number.isSafeInteger(totalQuantity) || totalQuantity > 2147483647)
    ) {
      throw new BadRequestException(
        this.buildErrorPayload(
          'INVALID_ORDER_QUANTITY',
          'Số lượng sản phẩm vượt giới hạn đơn hàng.',
        ),
      );
    }
    const orderTitle =
      computedItems.length === 1
        ? computedItems[0].title
        : `${computedItems[0].title} + ${computedItems.length - 1} mục`;
    const fulfillmentType = publicSale
      ? fulfillment_type.DELIVERY
      : dto.fulfillment_type ?? fulfillment_type.PICKUP_SCHOOL;
    const paymentMethod = dto.payment_method ?? payment_method.VIETQR;
    const orderCode = publicSale
      ? generateOrderCode('', 6)
      : await this.generateOrderCode(dto.phone);

    if (publicSale) {
      const account = this.getPaymentAccountConfig();
      buildVietQrPayload({
        bankBin: this.getQrBankBin(true)!,
        accountNo: account.accountNo,
        amount: subtotal,
        transferContent: buildPublicSaleMemo(dto.full_name ?? '', orderCode),
      });
    }

    try {
      const order = await this.prisma.$transaction<OrderWithItems>(
        async (tx) => {
          // Reserve the key first: concurrent retries wait here before touching stock.
          await tx.idempotency_keys.create({
            data: {
              scope: dto.idem_scope,
              key: dto.idem_key,
              request_hash: publicSale?.requestHash,
            },
          });
          const { creator, teamId, source } = await this.resolveCreatorAssignment(
            tx, creatorId, dto.team_ref_code, publicSale,
          );
          for (const [, requirement] of [...variantRequirements].sort(([left], [right]) => left.localeCompare(right))) {
            const updateResult = await tx.product_variants.updateMany({
              where: {
                id: requirement.variant.id,
                stock: { gte: requirement.quantity },
              },
              data: { stock: { decrement: requirement.quantity } },
            });

            if (updateResult.count !== 1) {
              const latest = await tx.product_variants.findUnique({
                where: { id: requirement.variant.id },
                select: { stock: true },
              });
              this.throwOutOfStock([
                {
                  variant_id: requirement.variant.id,
                  requested_qty: requirement.quantity,
                  available_stock: latest?.stock ?? 0,
                },
              ]);
            }
          }

          const createdOrder = await tx.orders.create({
            data: {
              code: orderCode,
              order_title: orderTitle,
              quantity: totalQuantity,
              fulfillment_type: fulfillmentType,

              full_name: dto.full_name || 'Khách vãng lai',
              phone: dto.phone || '0000000000',
              email: dto.email || 'guest@example.com',
              address: dto.address || (publicSale ? null : 'Mua tại quầy'),
              note: dto.note,
              grand_total_vnd: subtotal,
              payment_method: paymentMethod,
              payment_status: payment_status.PENDING,
              order_status: OrderStatus.CREATED,
              payment_reference: publicSale
                ? buildPublicSaleMemo(dto.full_name ?? '', orderCode)
                : orderCode,
              team_id: teamId ?? null,
              created_by_user_id: creator.id,
              seller_user_id: publicSale?.sellerUserId,
              seller_name_snapshot: publicSale?.sellerName,
              seller_team_name_snapshot: publicSale?.teamName,
              team_assignment_source: source ?? undefined,
              shipment: {
                create: {
                  status: 'ASSIGNED',
                  assigned_user_id: creator.id,
                  assigned_name: creator.full_name,
                  assigned_phone: creator.phone,
                },
              },
              items: {
                create: computedItems.map((item) => ({
                  variant_id: item.variantId,
                  combo_id: item.comboId,
                  title_snapshot: item.title,
                  unit_price_vnd: item.unitPrice,
                  quantity: item.quantity,
                  line_total_vnd: item.lineTotal,
                  component_snapshot: item.componentSnapshot ?? undefined,
                })),
              },
            },
            include: { items: true, team: true },
          });

          await tx.idempotency_keys.update({
            where: { scope_key: { scope: dto.idem_scope, key: dto.idem_key } },
            data: { order_code: createdOrder.code },
          });

          return createdOrder;
        },
      );

      return this.toOrderResponse(order);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existedKey = await this.prisma.idempotency_keys.findFirst({
          where: { scope: dto.idem_scope, key: dto.idem_key },
        });
        this.ensureRequestMatches(existedKey?.request_hash, publicSale);
        if (existedKey?.order_code) {
          const found = await this.prisma.orders.findFirst({
            where: { code: existedKey.order_code },
            include: { items: true },
          });
          if (found) {
            this.validateReplayCreator(found, creatorId, publicSale);
            assertOrderNotDeleted(found);
            return this.toOrderResponse(found);
          }
        }
        const target = error.meta?.target;
        const codeCollision = Array.isArray(target)
          ? target.length === 1 && target[0] === 'code'
          : target === 'orders_code_key';
        if (publicSale && !existedKey && codeCollision) {
          // The rejected transaction has rolled back its key and inventory.
          if (publicCodeAttempt < 4)
            return this.checkout(dto, publicSale, creatorContext, publicCodeAttempt + 1);
          throw new ServiceUnavailableException(
            this.buildErrorPayload(
              'ORDER_CODE_UNAVAILABLE',
              'Chưa cấp được mã đơn. Vui lòng thử lại đơn này.',
            ),
          );
        }
      }

      if (error instanceof HttpException) {
        throw error;
      }

      throw new InternalServerErrorException(
        this.buildErrorPayload(
          'UNKNOWN_ERROR',
          'Unexpected error while processing checkout.',
        ),
      );
    }
  }

  private validateReplayCreator(
    order: OrderWithItems,
    creatorId: string,
    publicSale?: PublicSaleCheckoutContext,
  ) {
    // A matching public-sale fingerprint already binds the seller and team.
    // Historical ordinary orders have no reliable creator to authorize a replay.
    if (!publicSale && order.created_by_user_id !== creatorId) {
      throw new ForbiddenException('CHECKOUT_CREATOR_MISMATCH');
    }
    if (publicSale && order.created_by_user_id && order.created_by_user_id !== creatorId) {
      throw new ForbiddenException('CHECKOUT_CREATOR_MISMATCH');
    }
  }

  private async resolveCreatorAssignment(
    tx: Prisma.TransactionClient,
    creatorId: string,
    teamCode?: string,
    publicSale?: PublicSaleCheckoutContext,
  ) {
    if (publicSale) {
      const creators = await tx.$queryRaw<CheckoutCreator[]>`
        SELECT u.id, u.full_name, u.phone, u.role FROM sale_credentials sc
        JOIN team_members m ON m.id = sc.team_member_id
        JOIN teams t ON t.id = m.team_id
        JOIN users u ON u.id = m.user_id
        WHERE sc.id = ${publicSale.credentialId}::uuid
          AND sc.code_digest = ${publicSale.credentialDigest}
          AND m.id = ${publicSale.memberId}::uuid
          AND m.user_id = ${creatorId}::uuid AND m.team_id = ${publicSale.teamId}::uuid
          AND m.role IN ('STAFF', 'MANAGER') AND u.role IN ('ADMIN', 'STAFF')
          AND sc.revoked_at IS NULL AND t.is_active = TRUE
        FOR SHARE OF sc, m, t, u`;
      if (!creators.length) throw new ForbiddenException(this.buildErrorPayload(
        'SALE_CODE_INVALID', 'Mã bán hàng không hợp lệ hoặc đã ngừng sử dụng.',
      ));
      return { creator: creators[0], teamId: publicSale.teamId, source: team_assignment_source.MANUAL };
    }

    const creators = await tx.$queryRaw<CheckoutCreator[]>`
      SELECT id, full_name, phone, role FROM users
      WHERE id = ${creatorId}::uuid AND role IN ('ADMIN', 'STAFF') FOR SHARE`;
    const creator = creators[0];
    if (!creator) throw new ForbiddenException('CHECKOUT_CREATOR_INVALID');

    if (creator.role === 'STAFF') {
      const teams = await tx.$queryRaw<Array<{ id: string; code: string }>>`
        SELECT t.id, t.code FROM team_members m JOIN teams t ON t.id = m.team_id
        WHERE m.user_id = ${creator.id}::uuid AND m.role IN ('STAFF', 'MANAGER')
          AND t.is_active = TRUE AND (${teamCode ?? null}::text IS NULL OR t.code = ${teamCode ?? null})
        ORDER BY m.created_at ASC, m.id ASC LIMIT 1 FOR SHARE OF m, t`;
      if (!teams.length) throw new ForbiddenException('CHECKOUT_TEAM_NOT_ALLOWED');
      return { creator, teamId: teams[0].id, source: teamCode ? team_assignment_source.REFERRAL : team_assignment_source.AUTO };
    }

    const teamId = await this.resolveTeamForCheckout(teamCode, tx);
    if (!teamId) throw new ForbiddenException('CHECKOUT_TEAM_NOT_ALLOWED');
    const teams = await tx.$queryRaw<Array<{ id: string; code: string }>>`
      SELECT id, code FROM teams WHERE id = ${teamId}::uuid AND is_active = TRUE FOR SHARE`;
    if (!teams.length) throw new ForbiddenException('CHECKOUT_TEAM_NOT_ALLOWED');
    return { creator, teamId, source: teams[0].code === teamCode ? team_assignment_source.REFERRAL : team_assignment_source.AUTO };
  }

  private async generateOrderCode(phone?: string): Promise<string> {
    // normalize phone
    const digits = (phone || '0000000000').replace(/\D/g, '');
    if (!digits) {
      // Fallback for empty digits if somehow passed
      return `ORD-${Date.now()}`;
    }

    // create 3-digit random number from 000–999
    const random = Math.floor(Math.random() * 1000)
      .toString()
      .padStart(3, '0');

    const base = `${random}-${digits}`;

    // ensure unique
    let code = base;
    let attempt = 1;
    const MAX_ATTEMPTS = 1000;

    while (attempt <= MAX_ATTEMPTS) {
      const exists = await this.prisma.orders.findUnique({
        where: { code },
        select: { id: true },
      });

      if (!exists) return code;

      attempt++;
      code = `${base}-${attempt}`;
    }

    throw new Error('Failed to generate unique order code');
  }

  async getPaymentIntent(code: string): Promise<PaymentIntentResponseDto> {
    const order = await this.prisma.orders.findUnique({
      where: { code },
    });

    if (!order) {
      throw new NotFoundException(
        this.buildErrorPayload('ORDER_NOT_FOUND', 'Order not found'),
      );
    }

    assertOrderNotDeleted(order);
    if (order.order_status === OrderStatus.CANCELLED) {
      throw new ConflictException(
        this.buildErrorPayload(
          'ORDER_CANCELLED',
          'Đơn hàng đã bị hủy. Vui lòng liên hệ đội phụ trách.',
        ),
      );
    }

    if (
      order.payment_status !== payment_status.PENDING &&
      order.payment_status !== payment_status.SUCCESS
    ) {
      throw new BadRequestException(
        this.buildErrorPayload(
          'ORDER_NOT_PAYABLE',
          'Trạng thái đơn hàng không hợp lệ cho việc thanh toán.',
        ),
      );
    }

    const paymentAccount = this.getPaymentAccountConfig();

    const transferContent = order.payment_reference ?? order.code;
    const qrPath = `/api/orders/${encodeURIComponent(order.code)}/payment-qr.png`;
    const hasQr = Boolean(
      this.getQrBankBin(order.seller_name_snapshot != null),
    );

    return {
      order_code: order.code,
      payment_status: order.payment_status,
      payment_method: order.payment_method,
      order_status: order.order_status,
      fulfillment_type: order.fulfillment_type,
      is_public_sale: order.seller_name_snapshot != null,
      amount_vnd: order.grand_total_vnd,
      transfer_content: transferContent,
      bank: {
        bank_code: paymentAccount.bankCode,
        account_no: paymentAccount.accountNo,
        account_name: paymentAccount.accountName,
      },
      ...(hasQr ? { qr_image_url: qrPath, qr_download_url: qrPath } : {}),
    };
  }

  async getPaymentQr(code: string): Promise<Buffer> {
    const payment = await this.getPaymentIntent(code);
    const input = {
      bankBin: this.getQrBankBin(true)!,
      accountNo: payment.bank.account_no,
      amount: payment.amount_vnd,
      transferContent: payment.transfer_content,
    };
    if (
      payment.is_public_sale &&
      /^[A-Za-z0-9]+ gayquyxtn27 [A-Z0-9]{6}$/.test(input.transferContent) &&
      input.transferContent.length <= 40
    ) {
      return generateVietQrServicePng(input, payment.bank.account_name);
    }
    return generateVietQrPng(input);
  }

  private getQrBankBin(required = false): string | undefined {
    const bin = (
      this.config.get<string>('PAYMENT_BANK_BIN') ??
      this.config.get<string>('PAYMENT_BANK_CODE')
    )?.trim();
    if (bin && /^\d{6}$/.test(bin)) return bin;
    if (required)
      throw new ServiceUnavailableException(
        this.buildErrorPayload(
          'CONFIG_PAYMENT_BANK_BIN_MISSING',
          'Cần cấu hình PAYMENT_BANK_BIN gồm 6 chữ số để tạo VietQR.',
        ),
      );
    return undefined;
  }

  private ensureRequestMatches(
    storedHash: string | null | undefined,
    publicSale?: PublicSaleCheckoutContext,
  ) {
    if (publicSale && storedHash && storedHash !== publicSale.requestHash) {
      throw new ConflictException(
        this.buildErrorPayload(
          'IDEMPOTENCY_KEY_REUSED',
          'Lần xác nhận này đã được dùng cho nội dung khác. Vui lòng bắt đầu đơn mới.',
        ),
      );
    }
  }

  private getPaymentAccountConfig() {
    const bankCode = this.config.get<string>('PAYMENT_BANK_CODE')?.trim();
    const accountNo = (
      this.config.get<string>('PAYMENT_ACCOUNT_NO') ??
      this.config.get<string>('PAYMENT_ACCOUNT_NUMBER')
    )?.trim();
    const accountName = this.config.get<string>('PAYMENT_ACCOUNT_NAME')?.trim();

    if (!bankCode || !accountNo || !accountName) {
      throw new InternalServerErrorException(
        this.buildErrorPayload(
          'CONFIG_PAYMENT_ACCOUNT_MISSING',
          'Thiếu cấu hình tài khoản thanh toán. Vui lòng cập nhật thông tin tài khoản nhận tiền.',
        ),
      );
    }

    return {
      bankCode,
      accountNo,
      accountName,
    };
  }

  private async resolveTeamForCheckout(
    team_ref_code?: string,
    database: Prisma.TransactionClient = this.prisma,
  ): Promise<string | null> {
    if (team_ref_code) {
      const team = await database.teams.findFirst({
        where: { code: team_ref_code, is_active: true },
        select: { id: true },
      });

      if (team) {
        return team.id;
      }
    }

    const rows = await database.$queryRaw<
      Array<{ id: string; revenue: bigint }>
    >`
      SELECT
        t.id,
        t.created_at,
        COALESCE(SUM(o.grand_total_vnd), 0) AS revenue
      FROM teams t
      LEFT JOIN orders o
        ON o.team_id = t.id
       AND o.payment_status = 'SUCCESS'
      WHERE t.is_active = TRUE
      GROUP BY t.id, t.created_at
      ORDER BY revenue ASC, t.created_at ASC
      LIMIT 1;
    `;

    return rows[0]?.id ?? null;
  }

  private buildVariantItem(
    variant: VariantWithProduct,
    quantity: number,
  ): ComputedItem {
    const unitPrice = variant.price_vnd;
    const title = this.buildVariantTitle(variant);

    return {
      variantId: variant.id,
      title,
      unitPrice,
      quantity,
      lineTotal: unitPrice * quantity,
    };
  }

  private buildComboPricingData(combo: ComboWithComponents) {
    const componentSnapshot = combo.components.map((component) => {
      const componentPrice =
        component.unit_price_override_vnd ?? component.variant.price_vnd;
      return {
        variant_id: component.variant_id,
        sku: component.variant.sku,
        quantity: component.quantity,
        unit_price_vnd: componentPrice,
        price_version: Number(component.variant.price_version),
      };
    });

    const unitPrice = calculateComboUnitPrice(combo);

    return { unitPrice, componentSnapshot };
  }

  private buildVariantTitle(variant: VariantWithProduct): string {
    const baseName = variant.product?.name ?? variant.sku;
    const options = [variant.option1, variant.option2]
      .filter((option) => Boolean(option))
      .join(' ')
      .trim();
    return options ? `${baseName} ${options}` : baseName;
  }

  private accumulateVariantRequirement(
    requirements: Map<string, VariantRequirement>,
    variant: VariantWithProduct,
    quantity: number,
  ) {
    const existing = requirements.get(variant.id);
    if (existing) {
      existing.quantity += quantity;
      return;
    }
    requirements.set(variant.id, { variant, quantity });
  }

  private detectStockIssues(
    requirements: Map<string, VariantRequirement>,
  ): StockIssueDetail[] {
    const shortages: StockIssueDetail[] = [];
    for (const requirement of requirements.values()) {
      if (requirement.variant.stock < requirement.quantity) {
        shortages.push({
          variant_id: requirement.variant.id,
          requested_qty: requirement.quantity,
          available_stock: requirement.variant.stock,
        });
      }
    }
    return shortages;
  }

  private throwPriceChanged(items: PriceChangeDetail[]): never {
    throw new HttpException(
      this.buildErrorPayload(
        'PRICE_CHANGED',
        'Giá sản phẩm đã thay đổi, vui lòng xem lại giỏ hàng.',
        { items },
      ),
      HttpStatus.CONFLICT,
    );
  }

  private throwOutOfStock(items: StockIssueDetail[]): never {
    throw new HttpException(
      this.buildErrorPayload(
        'OUT_OF_STOCK',
        'Một số sản phẩm không đủ tồn kho.',
        { items },
      ),
      HttpStatus.CONFLICT,
    );
  }

  private buildErrorPayload(
    errorCode: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    const payload: {
      error_code: string;
      message: string;
      details?: Record<string, unknown>;
    } = {
      error_code: errorCode,
      message,
    };

    if (details) {
      payload.details = details;
    }

    return payload;
  }

  private toOrderResponse(order: OrderWithItems): OrderResponseDto {
    return {
      code: order.code,
      created_by_user_id: order.created_by_user_id ?? null,
      full_name: order.full_name,
      phone: order.phone,
      fulfillment_type: order.fulfillment_type,
      payment_method: order.payment_method,
      payment_status: order.payment_status,
      order_status: order.order_status,
      grand_total_vnd: order.grand_total_vnd,
      items: order.items.map((item) => ({
        title: item.title_snapshot,
        variant_id: item.variant_id,
        combo_id: item.combo_id,
        unit_price_vnd: item.unit_price_vnd,
        quantity: item.quantity,
        line_total_vnd: item.line_total_vnd,
      })),
      team: (order as any).team
        ? {
            id: (order as any).team.id,
            code: (order as any).team.code,
            name: (order as any).team.name,
          }
        : undefined,
      delivery_attempts: order.delivery_attempts,
      delivery_failed_at: order.delivery_failed_at ?? undefined,
      delivery_failed_reason: order.delivery_failed_reason ?? undefined,
      fulfilled_at: order.fulfilled_at ?? undefined,
      cancelled_at: order.cancelled_at ?? undefined,
      cancelled_reason: order.cancelled_reason ?? undefined,
    };
  }
}
