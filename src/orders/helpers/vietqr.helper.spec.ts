import {
  buildVietQrPayload,
  generateVietQrPng,
  generateVietQrServicePng,
} from './vietqr.helper';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const input = {
  bankBin: '970407',
  accountNo: '19036688889999',
  amount: 2500000,
  transferContent: 'HD0012',
};

function parseTlv(value: string): Record<string, string> {
  const fields: Record<string, string> = {};
  let offset = 0;
  while (offset < value.length) {
    const id = value.slice(offset, offset + 2);
    const length = Number(value.slice(offset + 2, offset + 4));
    const field = value.slice(offset + 4, offset + 4 + length);
    expect(field).toHaveLength(length);
    fields[id] = field;
    offset += length + 4;
  }
  expect(offset).toBe(value.length);
  return fields;
}

describe('VietQR bank-account payload', () => {
  it('matches an independently checked CRC-16/CCITT-FALSE vector', () => {
    expect(buildVietQrPayload(input)).toBe(
      '00020101021238580010A000000727012800069704070114190366888899990208QRIBFTTA5303704540725000005802VN62100806HD00126304A938',
    );
  });

  it('contains the precise recipient, amount and case-sensitive transfer memo', () => {
    const transferContent = 'NguyenVanAn_GayquyXTN2027_XTN27-ABC123';
    const fields = parseTlv(buildVietQrPayload({ ...input, transferContent }));
    const merchant = parseTlv(fields['38']);
    expect(merchant['00']).toBe('A000000727');
    expect(merchant['02']).toBe('QRIBFTTA');
    expect(parseTlv(merchant['01'])).toEqual({
      '00': input.bankBin,
      '01': input.accountNo,
    });
    expect(fields['01']).toBe('12');
    expect(fields['53']).toBe('704');
    expect(fields['54']).toBe('2500000');
    expect(fields['58']).toBe('VN');
    expect(parseTlv(fields['62'])['08']).toBe(transferContent);
  });

  it('preserves the complete memo at the outer TLV capacity', () => {
    const fields = parseTlv(
      buildVietQrPayload({ ...input, transferContent: 'A'.repeat(95) }),
    );
    expect(fields['62']).toHaveLength(99);
    expect(parseTlv(fields['62'])['08']).toBe('A'.repeat(95));
  });

  it.each([
    { bankBin: 'MB' },
    { accountNo: '' },
    { accountNo: '12345678901234567890' },
    { amount: 0 },
    { amount: -1 },
    { amount: 1.5 },
    { amount: 10000000000000 },
    { transferContent: 'A'.repeat(96) },
    { transferContent: 'Có dấu' },
    { transferContent: 'broken\ncontent' },
  ])('rejects invalid payment input %j without truncating it', (override) => {
    expect(() => buildVietQrPayload({ ...input, ...override })).toThrow();
  });

  it('returns a genuine PNG with useful scan dimensions', async () => {
    const png = await generateVietQrPng(input);
    expect(Buffer.isBuffer(png)).toBe(true);
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(png.readUInt32BE(16)).toBe(768);
    expect(png.readUInt32BE(20)).toBe(768);
  }, 15_000);
});

describe('official VietQR image service', () => {
  const transferContent = 'VanAn gayquyxtn27 A1B2C3';
  const serviceInput = { ...input, transferContent };
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="540" height="640"><rect width="540" height="640" fill="white"/><rect x="40" y="40" width="460" height="460" fill="black"/></svg>';
  const originalFetch = globalThis.fetch;
  let fetchMock: jest.MockedFunction<typeof fetch>;

  beforeEach(() => {
    fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue(
        new Response(svg, {
          headers: { 'Content-Type': 'image/svg+xml; charset=utf-8' },
        }),
      );
    globalThis.fetch = fetchMock;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.useRealTimers();
  });

  it('requests the fixed official SVG endpoint with exact encoded payment fields and returns a real high-resolution PNG', async () => {
    const png = await generateVietQrServicePng(
      serviceInput,
      'NGUYEN VAN A & B',
    );
    const [target, options] = fetchMock.mock.calls[0] as [URL, RequestInit];
    const url = new URL(target);
    expect(url.origin).toBe('https://img.vietqr.io');
    expect(url.pathname).toBe('/image/970407-19036688889999-compact2.svg');
    expect(url.searchParams.get('amount')).toBe('2500000');
    expect(url.searchParams.get('addInfo')).toBe(transferContent);
    expect(url.searchParams.get('accountName')).toBe('NGUYEN VAN A & B');
    expect([...url.searchParams.keys()]).toHaveLength(3);
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(Buffer.isBuffer(png)).toBe(true);
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(png.readUInt32BE(16)).toBe(1080);
    expect(png.readUInt32BE(20)).toBe(1280);
  });

  it('preserves the memo up to the independently verified 40-character limit', async () => {
    await generateVietQrServicePng(
      { ...serviceInput, transferContent: 'A'.repeat(40) },
      'TEN TAI KHOAN',
    );
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.searchParams.get('addInfo')).toBe('A'.repeat(40));
  });

  it('keeps embedded PNG artwork from the VietQR SVG and flattens transparent areas to white', async () => {
    const redPixelPng =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAANSURBVAiZY7gjp/EfAAUeAiJQ2JIQAAAAAElFTkSuQmCC';
    const embeddedSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="540" height="640"><image href="data:image/png;base64,${redPixelPng}" x="100" y="100" width="100" height="100"/></svg>`;
    fetchMock.mockResolvedValueOnce(
      new Response(embeddedSvg, {
        headers: { 'Content-Type': 'image/svg+xml' },
      }),
    );
    const png = await generateVietQrServicePng(serviceInput, 'TEN TAI KHOAN');
    const image = await loadImage(png);
    const canvas = createCanvas(image.width, image.height);
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    expect(Array.from(context.getImageData(300, 300, 1, 1).data)).toEqual([
      220, 30, 40, 255,
    ]);
    expect(Array.from(context.getImageData(20, 20, 1, 1).data)).toEqual([
      255, 255, 255, 255,
    ]);
  });

  it.each([
    { transferContent: 'A'.repeat(41) },
    { transferContent: 'VanAn_gayquyxtn27_A1B2C3' },
    { transferContent: 'VanAn gayquyxtn27 A1B-2C3' },
    { bankBin: 'ICB' },
    { accountNo: '../invalid' },
    { amount: 0 },
  ])(
    'rejects unsupported input before calling VietQR instead of sanitizing or truncating %j',
    async (override) => {
      await expect(
        generateVietQrServicePng(
          { ...serviceInput, ...override },
          'TEN TAI KHOAN',
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    () => new Response('busy', { status: 429 }),
    () => new Response('upstream unavailable', { status: 503 }),
    () =>
      new Response('{}', { headers: { 'Content-Type': 'application/json' } }),
    () =>
      new Response('not an svg', {
        headers: { 'Content-Type': 'image/svg+xml' },
      }),
    () =>
      new Response('<svg invalid/>', {
        headers: { 'Content-Type': 'image/svg+xml' },
      }),
  ])(
    'reports provider/format failures as a retryable 503 without generating a fallback QR',
    async (response) => {
      fetchMock.mockResolvedValueOnce(response());
      await expect(
        generateVietQrServicePng(serviceInput, 'TEN TAI KHOAN'),
      ).rejects.toMatchObject({
        status: 503,
        response: expect.objectContaining({ error_code: 'VIETQR_UNAVAILABLE' }),
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('bounds upstream request time and exposes a retryable failure', async () => {
    jest.useFakeTimers();
    fetchMock.mockImplementationOnce(
      (_url, options: RequestInit) =>
        new Promise((_resolve, reject) => {
          options.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        }),
    );
    const assertion = expect(
      generateVietQrServicePng(serviceInput, 'TEN TAI KHOAN'),
    ).rejects.toMatchObject({ status: 503 });
    await jest.advanceTimersByTimeAsync(8_000);
    await assertion;
    expect((fetchMock.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(
      true,
    );
  });
});
