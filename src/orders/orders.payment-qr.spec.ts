import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { OrdersService } from './orders.service';
import * as qr from './helpers/vietqr.helper';

describe('public sale VietQR image source', () => {
  afterEach(() => jest.restoreAllMocks());

  const createService = (reference: string) => {
    const order = {
      code: 'ABC234',
      payment_status: 'PENDING',
      order_status: 'CREATED',
      grand_total_vnd: 50000,
      payment_reference: reference,
      seller_name_snapshot: 'TNV',
    };
    const prisma = { orders: { findUnique: jest.fn().mockResolvedValue(order) } };
    const values = {
      PAYMENT_BANK_CODE: '970436',
      PAYMENT_ACCOUNT_NO: '123456789',
      PAYMENT_ACCOUNT_NAME: 'QUY TEST',
    };
    const config = { get: (key: string) => values[key as keyof typeof values] };
    return new OrdersService(prisma as unknown as PrismaService, config as ConfigService);
  };

  it('requests a real VietQR template for the new safe short memo', async () => {
    const png = Buffer.from('provider PNG');
    const serviceImage = jest.spyOn(qr, 'generateVietQrServicePng').mockResolvedValue(png);
    const localImage = jest.spyOn(qr, 'generateVietQrPng');
    await expect(createService('VanAn gayquyxtn27 ABC234').getPaymentQr('ABC234')).resolves.toBe(png);
    expect(serviceImage).toHaveBeenCalledWith({
      bankBin: '970436', accountNo: '123456789', amount: 50000,
      transferContent: 'VanAn gayquyxtn27 ABC234',
    }, 'QUY TEST');
    expect(localImage).not.toHaveBeenCalled();
  });

  it('preserves existing stored references without sending them to a provider that changes them', async () => {
    const png = Buffer.from('legacy PNG');
    const localImage = jest.spyOn(qr, 'generateVietQrPng').mockResolvedValue(png);
    const serviceImage = jest.spyOn(qr, 'generateVietQrServicePng');
    const legacy = 'NguyenVanAn_GayquyXTN2027_XTN27-ABC123';
    await expect(createService(legacy).getPaymentQr('ABC234')).resolves.toBe(png);
    expect(localImage).toHaveBeenCalledWith(expect.objectContaining({ transferContent: legacy }));
    expect(serviceImage).not.toHaveBeenCalled();
  });
});
