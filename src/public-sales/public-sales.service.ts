import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { fulfillment_type, payment_method } from '@prisma/client';
import { OrdersService } from '../orders/orders.service';
import { normalizeCustomerName } from '../orders/helpers/public-sale.helper';
import { SaleCredentialsService } from './sale-credentials.service';
import { PublicSaleDto } from './dto/public-sale.dto';

@Injectable()
export class PublicSalesService {
  constructor(
    private readonly credentials: SaleCredentialsService,
    private readonly orders: OrdersService,
  ) {}

  async checkout(dto: PublicSaleDto) {
    const seller = await this.credentials.resolve(dto.seller_code);
    const name = normalizeCustomerName(dto.customer_name);
    const phone = dto.customer_phone;
    const paymentMethod = dto.payment_method ?? payment_method.VIETQR;
    const canonicalItems = dto.items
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
          member_id: seller.memberId,
          seller_user_id: seller.sellerUserId,
          team_id: seller.teamId,
          customer_name: name,
          ...(phone && { customer_phone: phone }),
          items: canonicalItems,
          // Default transfers must retain the pre-existing idempotency fingerprint.
          ...(paymentMethod === payment_method.CASH && {
            payment_method: payment_method.CASH,
          }),
        }),
      )
      .digest('hex');
    const order = await this.orders.checkout(
      {
        full_name: name,
        ...(phone && { phone }),
        items: dto.items,
        idem_scope: 'public-sale',
        idem_key: dto.idem_key,
        payment_method: paymentMethod,
        fulfillment_type: fulfillment_type.DELIVERY,
      },
      { ...seller, requestHash },
    );
    const payment = await this.orders.getPaymentIntent(order.code);
    return {
      order,
      payment,
      seller: { name: seller.sellerName, team_name: seller.teamName },
    };
  }
}
