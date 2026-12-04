import { BadGatewayException, Injectable } from '@nestjs/common';
import axios from 'axios';
import { ConfigService } from '@nestjs/config';
import {
  PaymentInitResult,
  PaymentProvider,
} from '../interfaces/payment-provider.interface';

@Injectable()
export class VietQrProvider implements PaymentProvider {
  constructor(private readonly configService: ConfigService) {}

  async getImage(input: {
    bankCode: string;
    accountNo: string;
    accountName: string;
    amount: number;
    description: string;
  }) {
    if (
      !/^[A-Za-z0-9]+$/.test(input.bankCode) ||
      !/^\d+$/.test(input.accountNo)
    ) {
      throw new BadGatewayException({
        error_code: 'QR_UNAVAILABLE',
        message: 'Thông tin ngân hàng nhận tiền chưa hợp lệ.',
      });
    }
    const url = new URL(
      `https://img.vietqr.io/image/${input.bankCode}-${input.accountNo}-compact2.png`,
    );
    url.search = new URLSearchParams({
      amount: String(input.amount),
      addInfo: input.description,
      accountName: input.accountName,
    }).toString();
    try {
      const response = await axios.get<ArrayBuffer>(url.toString(), {
        responseType: 'arraybuffer',
        timeout: 8000,
        maxContentLength: 2 * 1024 * 1024,
        maxRedirects: 0,
      });
      const image = Buffer.from(response.data);
      if (
        image
          .subarray(0, 8)
          .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      )
        return { image, contentType: 'image/png', extension: 'png' };
      // VietQR can return SVG even from a .png URL. Preserve its real type for downloads.
      if (/^\s*(?:<\?xml[^>]*>\s*)?<svg\b/i.test(image.toString('utf8')))
        return { image, contentType: 'image/svg+xml', extension: 'svg' };
    } catch {
      /* Do not log provider URLs, bank data or request bodies. */
    }
    throw new BadGatewayException({
      error_code: 'QR_UNAVAILABLE',
      message:
        'Đơn đã tạo, ảnh QR chưa tải được. Vui lòng thử lại QR của đơn này.',
    });
  }

  async createPayment(input: {
    donationCode: string;
    amount: number;
    description: string;
  }): Promise<PaymentInitResult> {
    const bankBin = this.configService.get<string>('VIETQR_BANK_CODE');
    const accountNo = this.configService.get<string>('VIETQR_ACCOUNT_NO');
    const accountName = this.configService.get<string>('VIETQR_ACCOUNT_NAME');

    if (!bankBin || !accountNo || !accountName) {
      throw new Error(
        'Missing VietQR configuration (VIETQR_BANK_CODE, VIETQR_ACCOUNT_NO, VIETQR_ACCOUNT_NAME)',
      );
    }

    // Format: https://img.vietqr.io/image/<BANK_BIN>-<ACCOUNT_NO>-<TEMPLATE>.png?amount=<AMOUNT>&addInfo=<CONTENT>&accountName=<NAME>
    const qrText = `https://img.vietqr.io/image/${bankBin}-${accountNo}-compact2.png?amount=${input.amount}&addInfo=${encodeURIComponent(input.description)}&accountName=${encodeURIComponent(accountName)}`;

    return {
      payment_ref: input.donationCode,
      provider_payload: {
        bankBin,
        accountNo,
        accountName,
        template: 'compact2',
        description: input.description,
      },
      qr_data: qrText,
    };
  }
}
