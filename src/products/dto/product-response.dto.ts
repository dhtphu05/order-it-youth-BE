import { ApiProperty } from '@nestjs/swagger';

export class ProductVariantDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  sku: string;

  @ApiProperty({ type: String, nullable: true, required: false })
  option1: string | null;

  @ApiProperty({ type: String, nullable: true, required: false })
  option2: string | null;

  @ApiProperty({ type: 'integer' })
  price_vnd: number;

  @ApiProperty({ type: 'integer', format: 'int64' })
  price_version: number;

  @ApiProperty({ type: 'integer' })
  stock: number;
}

export class ProductResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ type: String, nullable: true, required: false })
  description: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Ảnh sản phẩm từ dữ liệu quản lý.',
  })
  image_url: string | null;

  @ApiProperty()
  is_donation_item: boolean;

  @ApiProperty({ type: () => [ProductVariantDto] })
  variants: ProductVariantDto[];
}

export class ComboComponentVariantDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  sku: string;

  @ApiProperty({ type: String, nullable: true, required: false })
  option1: string | null;

  @ApiProperty({ type: String, nullable: true, required: false })
  option2: string | null;

  @ApiProperty({ type: 'integer' })
  price_vnd: number;

  @ApiProperty({ type: 'integer', format: 'int64' })
  price_version: number;

  @ApiProperty({ type: 'integer' })
  stock: number;
}

export class ComboComponentDto {
  @ApiProperty({ type: () => ComboComponentVariantDto })
  variant: ComboComponentVariantDto;

  @ApiProperty({ type: 'integer' })
  quantity: number;

  @ApiProperty({ type: 'integer', nullable: true })
  unit_price_override_vnd: number | null;
}

export class ComboResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Alias của cover_image_url cho storefront hiện tại.',
  })
  image_url: string | null;

  @ApiProperty({ type: String, nullable: true })
  cover_image_url: string | null;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    description: 'Giá BE đã tính, bao gồm giá override của thành phần.',
  })
  computed_price_vnd: number;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    description: 'Số combo còn bán được theo tồn kho thành phần.',
  })
  stock: number;

  @ApiProperty()
  slug: string;

  @ApiProperty({
    enum: [
      'FIXED_PRICE',
      'SUM_COMPONENTS',
      'SUM_MINUS_AMOUNT',
      'SUM_MINUS_PERCENT',
    ],
  })
  pricing_type: string;

  @ApiProperty({ type: 'integer' })
  list_price_vnd: number;

  @ApiProperty({ type: 'integer' })
  amount_off_vnd: number;

  @ApiProperty({ type: 'integer' })
  percent_off: number;

  @ApiProperty({ type: 'integer', format: 'int64' })
  price_version: number;

  @ApiProperty({ type: () => [ComboComponentDto] })
  components: ComboComponentDto[];
}
