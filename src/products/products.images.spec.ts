import { PrismaService } from '../prisma/prisma.service';
import { ProductsService } from './products.service';

describe('ProductsService public product images', () => {
  const prisma = { products: { findMany: jest.fn() } };
  let service: ProductsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ProductsService(prisma as unknown as PrismaService);
  });

  it.each([
    [
      'https://res.cloudinary.com/catalog/image/upload/notebook.webp',
      'https://res.cloudinary.com/catalog/image/upload/notebook.webp',
    ],
    [null, null],
    [undefined, null],
  ])(
    'returns image_url %s as %s without changing variants or prices',
    async (storedUrl, expectedUrl) => {
      prisma.products.findMany.mockResolvedValue([
        {
          id: 'product-notebook',
          name: 'Sổ tay gây quỹ',
          description: 'Khổ A5',
          is_donation_item: false,
          ...(storedUrl === undefined ? {} : { image_url: storedUrl }),
          variants: [
            {
              id: 'variant-blue',
              sku: 'NOTE-BLUE',
              option1: 'Xanh',
              option2: null,
              price_vnd: 35000,
              price_version: 1700000001n,
              stock: 11,
            },
            {
              id: 'variant-gift',
              sku: 'NOTE-GIFT',
              option1: null,
              option2: null,
              price_vnd: 0,
              price_version: 1700000002n,
              stock: 0,
            },
          ],
        },
      ]);

      expect(await service.listProducts()).toEqual([
        {
          id: 'product-notebook',
          name: 'Sổ tay gây quỹ',
          image_url: expectedUrl,
          image_urls: [],
          description: 'Khổ A5',
          is_donation_item: false,
          variants: [
            {
              id: 'variant-blue',
              sku: 'NOTE-BLUE',
              option1: 'Xanh',
              option2: null,
              price_vnd: 35000,
              price_version: 1700000001,
              stock: 11,
            },
            {
              id: 'variant-gift',
              sku: 'NOTE-GIFT',
              option1: null,
              option2: null,
              price_vnd: 0,
              price_version: 1700000002,
              stock: 0,
            },
          ],
        },
      ]);
      expect(prisma.products.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.products.findMany).toHaveBeenCalledWith({
        include: { variants: true },
        orderBy: { name: 'asc' },
      });
    },
  );
});
