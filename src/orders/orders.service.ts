import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { getComboPrice } from '../products/combo-price';
import { VietQrProvider } from '../payments/providers/vietqr.provider';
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

type VariantWithProduct = Prisma.product_variantsGetPayload<{
  include: { product: true };
}>;

type ComboWithComponents = Prisma.combosGetPayload<{
  include: {
    components: { include: { variant: { include: { product: true } } } };
  };
}>;

const orderInclude = { items: true, team: true, public_sale: true } as const;
type OrderWithItems = Prisma.ordersGetPayload<{ include: typeof orderInclude }>;
export type PublicSaleContext = {
  memberId: string;
  codeHash: string;
  requestHash: string;
};

export function publicSaleMemo(customerName: string, code: string) {
  const suffix = ' gayquyxtn27 ' + code;
  const name =
    customerName
      .trim()
      .split(/\s+/)
      .slice(-2)
      .join('')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .replace(/[^a-zA-Z0-9]/g, '') || 'Khach';
  return name.slice(0, 40 - suffix.length) + suffix;
}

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
    private readonly qr: VietQrProvider,
  ) {}

  async checkout(
    dto: CheckoutOrderDto,
    sale?: PublicSaleContext,
  ): Promise<OrderResponseDto> {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            // The database lock and unique key apply across processes, not only within one server.
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${dto.idem_scope}), hashtext(${dto.idem_key}))`;
            return this.checkoutTransaction(tx, dto, sale);
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
            maxWait: 10000,
            timeout: 15000,
          },
        );
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          ['P2002', 'P2034'].includes(error.code)
        )
          continue;
        if (error instanceof HttpException) throw error;
        throw new InternalServerErrorException(
          this.buildErrorPayload(
            'UNKNOWN_ERROR',
            'Chưa xử lý được đơn. Vui lòng thử lại cùng khóa tạo đơn.',
          ),
        );
      }
    }
    throw new ServiceUnavailableException(
      this.buildErrorPayload(
        'CHECKOUT_BUSY',
        'Đơn đang được xử lý. Vui lòng thử lại cùng khóa tạo đơn.',
      ),
    );
  }

  private async checkoutTransaction(
    tx: Prisma.TransactionClient,
    dto: CheckoutOrderDto,
    sale?: PublicSaleContext,
  ): Promise<OrderResponseDto> {
    const credential = sale
      ? await tx.sale_credentials.findUnique({
          where: { member_id: sale.memberId, code_hash: sale.codeHash },
          include: { member: { include: { team: true, user: true } } },
        })
      : null;
    const seller = credential?.member;
    if (
      sale &&
      (!credential ||
        credential.revoked_at ||
        !seller?.team.is_active ||
        seller.user.role !== 'STAFF')
    ) {
      throw new ForbiddenException(
        this.buildErrorPayload(
          'SALE_CODE_INVALID',
          'Mã TNV không hợp lệ hoặc đã ngừng hoạt động.',
        ),
      );
    }
    const existed = await tx.idempotency_keys.findFirst({
      where: { scope: dto.idem_scope, key: dto.idem_key },
    });

    if (existed?.order_code) {
      const order = await tx.orders.findFirst({
        where: { code: existed.order_code },
        include: orderInclude,
      });
      if (order) {
        if (
          sale &&
          (!order.public_sale ||
            order.public_sale.request_hash !== sale.requestHash ||
            order.public_sale.seller_user_id !== seller!.user_id)
        ) {
          throw new ConflictException(
            this.buildErrorPayload(
              'IDEMPOTENCY_CONFLICT',
              'Khóa tạo đơn đã được dùng cho nội dung khác.',
            ),
          );
        }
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

    const bank = sale ? this.getPaymentAccountConfig(true) : null;

    const variantIds = dto.items
      .filter((item) => item.variant_id)
      .map((item) => item.variant_id as string);
    const comboIds = dto.items
      .filter((item) => item.combo_id)
      .map((item) => item.combo_id as string);

    const [variants, combos] = await Promise.all([
      variantIds.length
        ? tx.product_variants.findMany({
            where: { id: { in: variantIds } },
            include: { product: true },
          })
        : [],
      comboIds.length
        ? tx.combos.findMany({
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

        if (
          BigInt(item.price_version) !== variant.price_version ||
          (sale &&
            item.client_price_vnd != null &&
            item.client_price_vnd !== variant.price_vnd)
        ) {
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
      if (!combo || !combo.is_active || (sale && !combo.components.length)) {
        throw new BadRequestException(
          this.buildErrorPayload('INVALID_COMBO', 'Combo không khả dụng.'),
        );
      }

      const comboPricing = this.buildComboPricingData(combo);

      if (
        BigInt(item.price_version) !== combo.price_version ||
        (sale &&
          item.client_price_vnd != null &&
          item.client_price_vnd !== comboPricing.unitPrice)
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
    if (stockIssues.length) {
      this.throwOutOfStock(stockIssues);
    }

    const subtotal = computedItems.reduce(
      (sum, item) => sum + item.lineTotal,
      0,
    );
    if (
      !Number.isSafeInteger(subtotal) ||
      subtotal < 0 ||
      subtotal > 2147483647 ||
      (sale && subtotal === 0)
    ) {
      throw new BadRequestException(
        this.buildErrorPayload(
          'INVALID_TOTAL',
          'Tổng tiền không hợp lệ để tạo đơn.',
        ),
      );
    }
    const totalQuantity = computedItems.reduce(
      (sum, item) => sum + item.quantity,
      0,
    );
    const orderTitle =
      computedItems.length === 1
        ? computedItems[0].title
        : `${computedItems[0].title} + ${computedItems.length - 1} mục`;
    const fulfillmentType =
      dto.fulfillment_type ?? fulfillment_type.PICKUP_SCHOOL;
    const paymentMethod = dto.payment_method ?? payment_method.VIETQR;
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const orderCode = sale
      ? Array.from(
          { length: 6 },
          () => alphabet[randomInt(alphabet.length)],
        ).join('')
      : await this.generateOrderCode(tx, dto.phone);
    const transferContent = sale
      ? publicSaleMemo(dto.full_name!, orderCode)
      : orderCode;

    const teamId = seller
      ? seller.team_id
      : await this.resolveTeamForCheckout(tx, dto.team_ref_code);
    let teamAssignmentSource: team_assignment_source | null = seller
      ? team_assignment_source.REFERRAL
      : null;

    if (teamId) {
      if (dto.team_ref_code) {
        const referralMatch = await tx.teams.findFirst({
          where: {
            id: teamId,
            code: dto.team_ref_code,
            is_active: true,
          },
          select: { id: true },
        });

        if (referralMatch) {
          teamAssignmentSource = team_assignment_source.REFERRAL;
        }
      }

      if (!teamAssignmentSource) {
        teamAssignmentSource = team_assignment_source.AUTO;
      }
    }

    const requirements = [...variantRequirements.values()].sort((a, b) =>
      a.variant.id.localeCompare(b.variant.id),
    );
    for (const requirement of requirements) {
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
      if (sale)
        await tx.stock_movements.create({
          data: {
            variant_id: requirement.variant.id,
            kind: 'SALE',
            quantity: -requirement.quantity,
            reason: 'Đơn ' + orderCode,
          },
        });
    }
    const createdOrder = await tx.orders.create({
      data: {
        code: orderCode,
        order_title: Array.from(orderTitle).slice(0, 180).join(''),
        quantity: totalQuantity,
        fulfillment_type: fulfillmentType,

        full_name: dto.full_name || 'Khách vãng lai',
        phone: sale ? '' : dto.phone || '0000000000',
        email: sale ? null : dto.email || 'guest@example.com',
        address: sale ? null : dto.address || 'Mua tại quầy',
        note: dto.note,
        grand_total_vnd: subtotal,
        payment_method: paymentMethod,
        payment_status: payment_status.PENDING,
        order_status: OrderStatus.CREATED,
        payment_reference: transferContent,
        team_id: teamId ?? null,
        team_assignment_source: teamAssignmentSource ?? undefined,
        public_sale:
          sale && seller && bank
            ? {
                create: {
                  seller_user_id: seller.user_id,
                  seller_name: seller.user.full_name,
                  team_name: seller.team.name,
                  request_hash: sale.requestHash,
                  bank_code: bank.bankCode,
                  account_no: bank.accountNo,
                  account_name: bank.accountName,
                },
              }
            : undefined,
        payments: sale
          ? {
              create: {
                method: payment_method.VIETQR,
                status: payment_status.PENDING,
                amount_vnd: subtotal,
                reference_code: transferContent,
                provider_payload: { source: 'PUBLIC_SALE' },
              },
            }
          : undefined,
        items: {
          create: computedItems.map((item) => ({
            variant_id: item.variantId,
            combo_id: item.comboId,
            title_snapshot: Array.from(item.title).slice(0, 180).join(''),
            unit_price_vnd: item.unitPrice,
            quantity: item.quantity,
            line_total_vnd: item.lineTotal,
            component_snapshot: item.componentSnapshot ?? undefined,
          })),
        },
      },
      include: orderInclude,
    });

    await tx.idempotency_keys.create({
      data: {
        scope: dto.idem_scope,
        key: dto.idem_key,
        order_code: createdOrder.code,
      },
    });

    return this.toOrderResponse(createdOrder);
  }

  private async generateOrderCode(
    tx: Prisma.TransactionClient,
    phone?: string,
  ): Promise<string> {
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
      const exists = await tx.orders.findUnique({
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
      include: { public_sale: true },
    });

    if (!order) {
      throw new NotFoundException(
        this.buildErrorPayload('ORDER_NOT_FOUND', 'Order not found'),
      );
    }

    if (
      !order.public_sale &&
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

    const paymentAccount = order.public_sale
      ? {
          bankCode: order.public_sale.bank_code,
          accountNo: order.public_sale.account_no,
          accountName: order.public_sale.account_name,
        }
      : this.getPaymentAccountConfig();

    const transferContent = order.payment_reference ?? order.code;

    return {
      order_code: order.code,
      payment_status: order.payment_status,
      amount_vnd: order.grand_total_vnd,
      transfer_content: transferContent,
      order_status: order.order_status,
      is_public_sale: Boolean(order.public_sale),
      ...(order.public_sale &&
      order.payment_status === 'PENDING' &&
      order.order_status !== 'CANCELLED'
        ? {
            qr_image_url: `/api/orders/${encodeURIComponent(order.code)}/payment-qr.png`,
            qr_download_url: `/api/orders/${encodeURIComponent(order.code)}/payment-qr.png`,
          }
        : {}),
      bank: {
        bank_code: paymentAccount.bankCode,
        account_no: paymentAccount.accountNo,
        account_name: paymentAccount.accountName,
      },
    };
  }

  async getPaymentQr(code: string) {
    const payment = await this.getPaymentIntent(code);
    if (payment.order_status === OrderStatus.CANCELLED)
      throw new ConflictException(
        this.buildErrorPayload(
          'ORDER_CANCELLED',
          'Đơn đã hủy, không tiếp tục thanh toán.',
        ),
      );
    if (
      !payment.is_public_sale ||
      payment.payment_status !== payment_status.PENDING
    )
      throw new BadRequestException(
        this.buildErrorPayload(
          'ORDER_NOT_PAYABLE',
          'Đơn không còn chờ thanh toán.',
        ),
      );
    return this.qr.getImage({
      bankCode: payment.bank.bank_code,
      accountNo: payment.bank.account_no,
      accountName: payment.bank.account_name,
      amount: payment.amount_vnd,
      description: payment.transfer_content,
    });
  }

  private getPaymentAccountConfig(forPublicSale = false) {
    const bankCode = this.config.get<string>('PAYMENT_BANK_CODE')?.trim();
    const accountNo = (
      this.config.get<string>('PAYMENT_ACCOUNT_NO') ??
      this.config.get<string>('PAYMENT_ACCOUNT_NUMBER')
    )?.trim();
    const accountName = this.config.get<string>('PAYMENT_ACCOUNT_NAME')?.trim();

    if (
      !bankCode ||
      !accountNo ||
      !accountName ||
      (forPublicSale &&
        (!/^[A-Za-z0-9]{1,40}$/.test(bankCode) ||
          !/^\d{1,40}$/.test(accountNo) ||
          accountName.length > 160))
    ) {
      if (forPublicSale)
        throw new ServiceUnavailableException(
          this.buildErrorPayload(
            'CONFIG_PAYMENT_ACCOUNT_MISSING',
            'Tài khoản nhận tiền chưa được cấu hình hợp lệ.',
          ),
        );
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
    tx: Prisma.TransactionClient,
    team_ref_code?: string,
  ): Promise<string | null> {
    if (team_ref_code) {
      const team = await tx.teams.findFirst({
        where: { code: team_ref_code, is_active: true },
        select: { id: true },
      });

      if (team) {
        return team.id;
      }
    }

    const rows = await tx.$queryRaw<Array<{ id: string; revenue: bigint }>>`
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

    const unitPrice = getComboPrice(combo);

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
      team: order.team
        ? {
            id: order.team.id,
            code: order.team.code,
            name: order.team.name,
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
