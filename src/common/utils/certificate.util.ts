import * as path from 'path';
import { existsSync } from 'fs';
import {
  GlobalFonts,
  type SKRSContext2D,
  createCanvas,
  loadImage,
} from '@napi-rs/canvas';
import QRCode from 'qrcode';

const qrRenderer = QRCode as {
  toBuffer(
    text: string,
    options: { type: 'png'; width: number; margin: number; errorCorrectionLevel: 'M' },
  ): Promise<Buffer>;
};

type RelativeUnit = `${number}%`;
type LayoutScalar = number | RelativeUnit;
type TextAlign = 'center' | 'end' | 'left' | 'right' | 'start';
type TextBaseline =
  | 'alphabetic'
  | 'bottom'
  | 'hanging'
  | 'ideographic'
  | 'middle'
  | 'top';

export interface CertificateRecord {
  [key: string]: unknown;
}

export interface CertificateTextLayout {
  x: LayoutScalar;
  y: LayoutScalar;
  maxWidth?: LayoutScalar;
  fontSize?: number;
  minFontSize?: number;
  fontFamily?: string;
  fontPath?: string;
  fontWeight?: string;
  color?: string;
  align?: TextAlign;
  baseline?: TextBaseline;
}

export interface CertificateQrLayout {
  x: LayoutScalar;
  y: LayoutScalar;
  size: LayoutScalar;
  padding?: LayoutScalar;
  backgroundColor?: string;
}

export interface CertificateLayout {
  nameField?: string;
  filenameField?: string;
  filenamePrefix?: string;
  qrMode?: 'full_record' | 'selected_fields' | 'name_only';
  qrFields?: string[];
  recordDefaults?: Record<string, string>;
  name: CertificateTextLayout;
  qr?: CertificateQrLayout | null;
}

export interface GenerateCertificateOptions {
  template: string | Buffer;
  record: CertificateRecord;
  layout?: Partial<CertificateLayout>;
}

const DEFAULT_CERT_TEMPLATE_PATH = path.join(
  process.cwd(),
  'assets',
  'images',
  'base_cert.png',
);
const DEFAULT_CERT_FONT_PATH = path.join(
  process.cwd(),
  'assets',
  'fonts',
  'BricolageGrotesque-Medium.ttf',
);
const DEFAULT_FONT_FAMILY = 'Bricolage Grotesque';

const DEFAULT_LAYOUT: CertificateLayout = {
  nameField: 'ho_ten',
  filenameField: 'ma_so_sinh_vien',
  filenamePrefix: 'certificate',
  qrMode: 'full_record',
  name: {
    x: '50%',
    y: '56%',
    maxWidth: '72%',
    fontSize: 76,
    minFontSize: 34,
    fontFamily: DEFAULT_FONT_FAMILY,
    fontWeight: '600',
    color: '#1d3557',
    align: 'center',
    baseline: 'middle',
  },
  qr: {
    x: '78%',
    y: '73%',
    size: '16%',
    padding: 16,
    backgroundColor: '#ffffff',
  },
};

let fontRegistered = false;
const registeredFontKeys = new Set<string>();

function ensureCertificateFont(): void {
  if (fontRegistered) {
    return;
  }

  if (!existsSync(DEFAULT_CERT_FONT_PATH)) {
    throw new Error(`Certificate font not found at ${DEFAULT_CERT_FONT_PATH}`);
  }

  GlobalFonts.registerFromPath(DEFAULT_CERT_FONT_PATH, DEFAULT_FONT_FAMILY);
  registeredFontKeys.add(`${DEFAULT_CERT_FONT_PATH}::${DEFAULT_FONT_FAMILY}`);
  fontRegistered = true;
}

function ensureLayoutFontRegistered(layout: CertificateTextLayout): void {
  ensureCertificateFont();

  if (!layout.fontPath) {
    return;
  }

  const resolvedFontPath = path.resolve(process.cwd(), layout.fontPath);
  if (!existsSync(resolvedFontPath)) {
    throw new Error(`Certificate layout font not found at ${resolvedFontPath}`);
  }

  const fontFamily = layout.fontFamily ?? DEFAULT_FONT_FAMILY;
  const fontKey = `${resolvedFontPath}::${fontFamily}`;

  if (registeredFontKeys.has(fontKey)) {
    return;
  }

  GlobalFonts.registerFromPath(resolvedFontPath, fontFamily);
  registeredFontKeys.add(fontKey);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveScalar(
  value: LayoutScalar | undefined,
  total: number,
  fallback: number,
): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string') {
    const normalized = value.trim();
    if (normalized.endsWith('%')) {
      const percentValue = Number.parseFloat(normalized.slice(0, -1));
      if (Number.isFinite(percentValue)) {
        return (percentValue / 100) * total;
      }
    }

    const numericValue = Number(normalized);
    if (Number.isFinite(numericValue)) {
      return numericValue;
    }
  }

  return fallback;
}

function mergeCertificateLayout(
  layout?: Partial<CertificateLayout>,
): CertificateLayout {
  return {
    ...DEFAULT_LAYOUT,
    ...layout,
    name: {
      ...DEFAULT_LAYOUT.name,
      ...layout?.name,
    },
    qr:
      layout?.qr === null
        ? undefined
        : layout?.qr === undefined
          ? DEFAULT_LAYOUT.qr
          : {
            ...DEFAULT_LAYOUT.qr,
            ...layout.qr,
          },
  };
}

function normalizeString(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }

  if (value === undefined || value === null) {
    return '';
  }

  // Keep string coercion for existing certificate templates with legacy values.
  // eslint-disable-next-line @typescript-eslint/no-base-to-string
  return String(value).trim();
}

function applyRecordDefaults(
  record: CertificateRecord,
  defaults?: Record<string, string>,
): CertificateRecord {
  if (!defaults) {
    return record;
  }

  const normalizedRecord: CertificateRecord = { ...record };

  for (const [key, defaultValue] of Object.entries(defaults)) {
    if (normalizeString(normalizedRecord[key]) === '') {
      normalizedRecord[key] = defaultValue;
    }
  }

  return normalizedRecord;
}

function stripVietnamese(input: string): string {
  return input.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function slugify(input: string): string {
  return stripVietnamese(input)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function inferName(record: CertificateRecord, fieldName?: string): string {
  const candidateFields = [
    fieldName,
    'ho_ten',
    'student_name',
    'full_name',
    'name',
  ].filter(Boolean) as string[];

  for (const field of candidateFields) {
    const value = normalizeString(record[field]);
    if (value) {
      return value;
    }
  }

  throw new Error(
    `Unable to infer certificate name. Expected one of: ${candidateFields.join(
      ', ',
    )}`,
  );
}

function buildOutputFileName(
  record: CertificateRecord,
  layout: CertificateLayout,
  index: number,
): string {
  const preferredValue = normalizeString(
    layout.filenameField ? record[layout.filenameField] : undefined,
  );
  const fallbackValue = inferName(record, layout.nameField);
  const slug = slugify(preferredValue || fallbackValue || `record-${index + 1}`);

  return `${layout.filenamePrefix ?? 'certificate'}-${slug || index + 1}.png`;
}

function buildQrPayload(
  record: CertificateRecord,
  layout: CertificateLayout,
  resolvedName: string,
): string {
  switch (layout.qrMode) {
    case 'name_only':
      return JSON.stringify({ [layout.nameField ?? 'ho_ten']: resolvedName });
    case 'selected_fields': {
      const fields = layout.qrFields ?? [];
      const picked = fields.reduce<Record<string, unknown>>((acc, field) => {
        if (field in record) {
          acc[field] = record[field];
        }
        return acc;
      }, {});

      return JSON.stringify(
        Object.keys(picked).length > 0
          ? picked
          : { [layout.nameField ?? 'ho_ten']: resolvedName },
      );
    }
    case 'full_record':
    default:
      return JSON.stringify(record);
  }
}

function fitFontSize(
  context: SKRSContext2D,
  text: string,
  layout: CertificateTextLayout,
  canvasWidth: number,
): number {
  const maxWidth = resolveScalar(layout.maxWidth, canvasWidth, canvasWidth * 0.72);
  const fontFamily = layout.fontFamily ?? DEFAULT_FONT_FAMILY;
  const fontWeight = layout.fontWeight ?? '600';
  const minFontSize = layout.minFontSize ?? 30;
  let fontSize = layout.fontSize ?? 72;

  while (fontSize > minFontSize) {
    context.font = `${fontWeight} ${fontSize}px "${fontFamily}"`;
    if (context.measureText(text).width <= maxWidth) {
      return fontSize;
    }
    fontSize -= 2;
  }

  return minFontSize;
}

export function parseCertificateRecords(input: string | Buffer): CertificateRecord[] {
  const rawText = Buffer.isBuffer(input) ? input.toString('utf-8') : input;
  const parsed: unknown = JSON.parse(rawText);

  if (Array.isArray(parsed)) {
    return parsed.filter(isPlainObject);
  }

  if (isPlainObject(parsed)) {
    const nestedCollections = ['data', 'items', 'records'];
    for (const key of nestedCollections) {
      if (Array.isArray(parsed[key])) {
        return (parsed[key] as unknown[]).filter(isPlainObject);
      }
    }

    return [parsed];
  }

  throw new Error('Certificate data file must be a JSON object or array.');
}

export function parseCertificateLayout(
  input?: string | Partial<CertificateLayout>,
): CertificateLayout {
  if (!input) {
    return mergeCertificateLayout();
  }

  const parsedInput =
    typeof input === 'string'
      ? (JSON.parse(input) as Partial<CertificateLayout>)
      : input;

  return mergeCertificateLayout(parsedInput);
}

export async function generateCertificateFromTemplate(
  options: GenerateCertificateOptions,
): Promise<Buffer> {
  const layout = mergeCertificateLayout(options.layout);
  ensureLayoutFontRegistered(layout.name);
  const resolvedRecord = applyRecordDefaults(options.record, layout.recordDefaults);
  const templateImage = await loadImage(options.template);
  const canvas = createCanvas(templateImage.width, templateImage.height);
  const context = canvas.getContext('2d');
  const resolvedName = inferName(resolvedRecord, layout.nameField);

  context.drawImage(templateImage, 0, 0, templateImage.width, templateImage.height);
  context.textAlign = layout.name.align ?? 'center';
  context.textBaseline = layout.name.baseline ?? 'middle';
  context.fillStyle = layout.name.color ?? '#000000';

  const fontSize = fitFontSize(
    context,
    resolvedName,
    layout.name,
    templateImage.width,
  );
  const fontFamily = layout.name.fontFamily ?? DEFAULT_FONT_FAMILY;
  const fontWeight = layout.name.fontWeight ?? '600';

  context.font = `${fontWeight} ${fontSize}px "${fontFamily}"`;
  context.fillText(
    resolvedName,
    resolveScalar(layout.name.x, templateImage.width, templateImage.width / 2),
    resolveScalar(layout.name.y, templateImage.height, templateImage.height / 2),
    resolveScalar(layout.name.maxWidth, templateImage.width, templateImage.width * 0.72),
  );

  if (layout.qr) {
    const qrSize = Math.round(
      resolveScalar(layout.qr.size, templateImage.width, templateImage.width * 0.16),
    );
    const qrPadding = resolveScalar(layout.qr.padding, qrSize, 16);
    const qrBuffer = await qrRenderer.toBuffer(
      buildQrPayload(resolvedRecord, layout, resolvedName),
      {
        type: 'png',
        width: qrSize,
        margin: 0,
        errorCorrectionLevel: 'M',
      },
    );
    const qrImage = await loadImage(qrBuffer);
    const qrX = resolveScalar(layout.qr.x, templateImage.width, templateImage.width * 0.78);
    const qrY = resolveScalar(layout.qr.y, templateImage.height, templateImage.height * 0.73);

    if (layout.qr.backgroundColor) {
      context.fillStyle = layout.qr.backgroundColor;
      context.fillRect(
        qrX - qrPadding,
        qrY - qrPadding,
        qrSize + qrPadding * 2,
        qrSize + qrPadding * 2,
      );
    }

    context.drawImage(qrImage, qrX, qrY, qrSize, qrSize);
  }

  return canvas.encode('png');
}

export async function generateCertificate(name: string): Promise<Buffer> {
  return generateCertificateFromTemplate({
    template: DEFAULT_CERT_TEMPLATE_PATH,
    record: { [DEFAULT_LAYOUT.nameField ?? 'ho_ten']: name },
    layout: {
      qr: null,
    },
  });
}

export function buildCertificateFileName(
  record: CertificateRecord,
  layoutInput?: string | Partial<CertificateLayout>,
  index = 0,
): string {
  const layout = parseCertificateLayout(layoutInput);
  return buildOutputFileName(
    applyRecordDefaults(record, layout.recordDefaults),
    layout,
    index,
  );
}
