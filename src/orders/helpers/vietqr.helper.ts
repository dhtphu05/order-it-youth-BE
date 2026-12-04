import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import QRCode from 'qrcode';
import sharp from 'sharp';

const renderer = QRCode as {
  toString(
    text: string,
    options: {
      type: 'svg';
      errorCorrectionLevel: 'M';
      width: number;
      margin: number;
    },
  ): Promise<string>;
};

export type VietQrInput = {
  bankBin: string;
  accountNo: string;
  amount: number;
  transferContent: string;
};

function tlv(id: string, value: string): string {
  const length = Buffer.byteLength(value, 'utf8');
  if (length > 99) {
    throw new BadRequestException({
      error_code: 'QR_CONTENT_TOO_LONG',
      message: 'Nội dung chuyển khoản vượt quá dung lượng mã QR.',
    });
  }
  return id + String(length).padStart(2, '0') + value;
}

function crc16(value: string): string {
  let crc = 0xffff;
  for (const byte of Buffer.from(value, 'ascii')) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = ((crc & 0x8000) !== 0 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

export function buildVietQrPayload(input: VietQrInput): string {
  if (
    !/^\d{6}$/.test(input.bankBin) ||
    !/^[A-Za-z0-9]{1,19}$/.test(input.accountNo) ||
    !Number.isSafeInteger(input.amount) ||
    input.amount < 1 ||
    input.amount > 9999999999999 ||
    !/^[\x20-\x7e]{1,95}$/.test(input.transferContent)
  ) {
    throw new BadRequestException({
      error_code: 'QR_PAYMENT_INVALID',
      message:
        'Thông tin ngân hàng, số tiền hoặc nội dung chuyển khoản không hợp lệ.',
    });
  }

  const beneficiary = tlv('00', input.bankBin) + tlv('01', input.accountNo);
  const merchant =
    tlv('00', 'A000000727') + tlv('01', beneficiary) + tlv('02', 'QRIBFTTA');
  // Preserve the agreed memo exactly. The outer 62 template has a 99-byte TLV capacity.
  const payload =
    tlv('00', '01') +
    tlv('01', '12') +
    tlv('38', merchant) +
    tlv('53', '704') +
    tlv('54', String(input.amount)) +
    tlv('58', 'VN') +
    tlv('62', tlv('08', input.transferContent)) +
    '6304';
  return payload + crc16(payload);
}

export async function generateVietQrPng(input: VietQrInput): Promise<Buffer> {
  const svg = await renderer.toString(buildVietQrPayload(input), {
    type: 'svg',
    errorCorrectionLevel: 'M',
    width: 768,
    margin: 4,
  });
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export async function generateVietQrServicePng(
  input: VietQrInput,
  accountName: string,
): Promise<Buffer> {
  buildVietQrPayload(input);
  if (!/^[A-Za-z0-9 ]{1,40}$/.test(input.transferContent)) {
    throw new BadRequestException({
      error_code: 'QR_CONTENT_UNSUPPORTED',
      message:
        'Nội dung VietQR chỉ gồm chữ không dấu, số và khoảng trắng, tối đa 40 ký tự.',
    });
  }

  const url = new URL(
    `https://img.vietqr.io/image/${input.bankBin}-${input.accountNo}-compact2.svg`,
  );
  url.search = new URLSearchParams({
    amount: String(input.amount),
    addInfo: input.transferContent,
    accountName,
  }).toString();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'error',
      headers: { Accept: 'image/svg+xml' },
    });
    if (
      !response.ok ||
      response.headers
        .get('content-type')
        ?.split(';')[0]
        .trim()
        .toLowerCase() !== 'image/svg+xml'
    )
      throw new Error('VietQR image unavailable');
    const svg = await response.text();
    if (!/^\s*(?:<\?xml[^>]*\?>\s*)?<svg[\s>]/.test(svg)) {
      throw new Error('VietQR did not return SVG');
    }
    return await sharp(Buffer.from(svg, 'utf8'))
      .resize({ width: 1080 })
      .flatten({ background: '#ffffff' })
      .png()
      .toBuffer();
  } catch {
    throw new ServiceUnavailableException({
      error_code: 'VIETQR_UNAVAILABLE',
      message: 'Chưa tải được VietQR. Vui lòng thử tải lại QR cho đơn này.',
    });
  } finally {
    clearTimeout(timeout);
  }
}
