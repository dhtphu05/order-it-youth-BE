import { BadRequestException } from '@nestjs/common';

export function normalizeCustomerName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

export function buildPublicSaleMemo(name: string, orderCode: string): string {
  const words = normalizeCustomerName(name)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .split(' ')
    .map((word) => word.replace(/[^A-Za-z0-9]/g, ''))
    .filter(Boolean)
    .slice(-2);
  if (!words.length) {
    throw new BadRequestException({
      error_code: 'CUSTOMER_NAME_INVALID',
      message: 'Tên khách hàng cần có chữ hoặc số.',
    });
  }
  if (!/^[A-Z0-9]{6}$/.test(orderCode)) {
    throw new BadRequestException({
      error_code: 'ORDER_CODE_INVALID',
      message: 'Mã đơn công khai cần gồm 6 ký tự chữ hoặc số.',
    });
  }
  const suffix = ` gayquyxtn27 ${orderCode}`;
  const customer = words.join('').slice(0, 40 - suffix.length);
  return `${customer}${suffix}`;
}
