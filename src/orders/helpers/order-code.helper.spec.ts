import { generateOrderCode } from './order-code.helper';

describe('order codes', () => {
  it('creates six-character public codes without a campaign prefix', () => {
    expect(generateOrderCode('', 6)).toMatch(
      /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/,
    );
  });

  it('retains the existing default and explicit prefixes for other callers', () => {
    expect(generateOrderCode()).toMatch(
      /^OIY-26-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/,
    );
    expect(generateOrderCode('EXISTING', 8)).toMatch(
      /^EXISTING-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/,
    );
  });
});
