import {
  buildPublicSaleMemo,
  normalizeCustomerName,
} from './public-sale.helper';

describe('short public-sale bank references', () => {
  it('keeps the full readable customer name for storage', () => {
    expect(normalizeCustomerName('  Nguyễn   Văn An  ')).toBe('Nguyễn Văn An');
  });

  it.each([
    ['Nguyễn Văn An', 'VanAn gayquyxtn27 ABC234'],
    ['  Trần  Thị Ánh  Đào ', 'AnhDao gayquyxtn27 ABC234'],
    ['Đạt', 'Dat gayquyxtn27 ABC234'],
    ['Nguyễn Văn !!! An', 'VanAn gayquyxtn27 ABC234'],
  ])('uses only the final two meaningful name words: %s', (name, expected) => {
    expect(buildPublicSaleMemo(name, 'ABC234')).toBe(expected);
  });

  it('shortens only the name when needed and always retains the complete short code', () => {
    const memo = buildPublicSaleMemo('Đặng'.repeat(15), 'ABC234');
    expect(memo).toHaveLength(40);
    expect(memo).toMatch(/^[A-Za-z0-9]+ gayquyxtn27 ABC234$/);
  });

  it.each(['!!!', '你好', '   '])(
    'rejects an unusable customer name %s',
    (name) => {
      expect(() => buildPublicSaleMemo(name, 'ABC234')).toThrow();
    },
  );

  it.each(['ABC-23', 'validation', 'ABC23', 'ABC2345'])(
    'rejects an unsafe short code %s',
    (code) => {
      expect(() => buildPublicSaleMemo('Nguyễn Văn An', code)).toThrow();
    },
  );
});
