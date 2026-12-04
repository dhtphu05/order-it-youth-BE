import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { getComboPrice } from './combo-price';
import {
  ComboResponseDto,
  ProductResponseDto,
} from './dto/product-response.dto';

@Injectable()
export class ProductsService {
  constructor(private readonly prisma: PrismaService) {}

  async listProducts(): Promise<ProductResponseDto[]> {
    const products = await this.prisma.products.findMany({
      include: { variants: true },
      orderBy: { name: 'asc' },
    });

    return products.map((product) => ({
      id: product.id,
      name: product.name,
      image_url: product.image_url,
      description: product.description,
      is_donation_item: product.is_donation_item,
      variants: product.variants.map((variant) => ({
        id: variant.id,
        sku: variant.sku,
        option1: variant.option1,
        option2: variant.option2,
        price_vnd: variant.price_vnd,
        price_version: Number(variant.price_version),
        stock: variant.stock,
      })),
    }));
  }

  async listActiveCombos(): Promise<ComboResponseDto[]> {
    const combos = await this.prisma.combos.findMany({
      where: { is_active: true },
      include: { components: { include: { variant: true } } },
      orderBy: { name: 'asc' },
    });
    return combos.map((combo) => ({
      id: combo.id,
      name: combo.name,
      image_url: combo.cover_image_url,
      cover_image_url: combo.cover_image_url,
      computed_price_vnd: getComboPrice(combo),
      stock: this.comboStock(combo.components),
      slug: combo.slug,
      pricing_type: combo.pricing_type,
      list_price_vnd: combo.list_price_vnd,
      amount_off_vnd: combo.amount_off_vnd,
      percent_off: combo.percent_off,
      price_version: Number(combo.price_version),
      components: combo.components.map((component) => ({
        quantity: component.quantity,
        unit_price_override_vnd: component.unit_price_override_vnd,
        variant: {
          id: component.variant.id,
          sku: component.variant.sku,
          option1: component.variant.option1,
          option2: component.variant.option2,
          price_vnd: component.variant.price_vnd,
          price_version: Number(component.variant.price_version),
          stock: component.variant.stock,
        },
      })),
    }));
  }

  private comboStock(
    components: { quantity: number; variant: { id: string; stock: number } }[],
  ) {
    const requirements = new Map<string, { quantity: number; stock: number }>();
    for (const { quantity, variant } of components) {
      const previous = requirements.get(variant.id);
      requirements.set(variant.id, {
        quantity: quantity + (previous?.quantity ?? 0),
        stock: variant.stock,
      });
    }
    return requirements.size
      ? Math.max(
          0,
          Math.min(
            ...[...requirements.values()].map(({ stock, quantity }) =>
              Math.floor(stock / quantity),
            ),
          ),
        )
      : 0;
  }
}
