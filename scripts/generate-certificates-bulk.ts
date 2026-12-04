import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import * as path from 'path';
import {
  buildCertificateFileName,
  generateCertificateFromTemplate,
  parseCertificateLayout,
  parseCertificateRecords,
} from '../src/common/utils/certificate.util';

function readArg(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }

  return process.argv[index + 1];
}

function requireArg(flag: string): string {
  const value = readArg(flag);
  if (!value) {
    throw new Error(`Missing required argument ${flag}`);
  }

  return value;
}

function buildJobId(prefix?: string): string {
  const safePrefix = (prefix ?? 'manual')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const timestamp = new Date()
    .toISOString()
    .replace(/[-:.TZ]/g, '')
    .slice(0, 14);
  const suffix = Math.random().toString(36).slice(2, 8);

  return `${safePrefix || 'manual'}-${timestamp}-${suffix}`;
}

async function resolveLayoutInput(layoutArg?: string): Promise<string | undefined> {
  if (!layoutArg) {
    return undefined;
  }

  const possiblePath = path.resolve(process.cwd(), layoutArg);
  if (existsSync(possiblePath)) {
    return fs.readFile(possiblePath, 'utf-8');
  }

  return layoutArg;
}

async function main() {
  const templatePath = path.resolve(process.cwd(), requireArg('--template'));
  const dataPath = path.resolve(process.cwd(), requireArg('--data'));
  const outArg = readArg('--out');
  const prefix = readArg('--prefix');
  const layoutInput = await resolveLayoutInput(readArg('--layout'));

  const jobId = buildJobId(prefix);
  const outputDirectory = outArg
    ? path.resolve(process.cwd(), outArg)
    : path.join(process.cwd(), 'public', 'certificates', 'batches', jobId);

  const [templateBuffer, dataBuffer] = await Promise.all([
    fs.readFile(templatePath),
    fs.readFile(dataPath),
  ]);

  const records = parseCertificateRecords(dataBuffer);
  const layout = parseCertificateLayout(layoutInput);

  if (records.length === 0) {
    throw new Error('No records found in the provided JSON file.');
  }

  await fs.mkdir(outputDirectory, { recursive: true });

  const files: Array<{
    index: number;
    file_name: string;
    full_name: string;
    identifier: string | null;
  }> = [];

  for (const [index, record] of records.entries()) {
    const fileName = buildCertificateFileName(record, layout, index);
    const outputPath = path.join(outputDirectory, fileName);
    const certificateBuffer = await generateCertificateFromTemplate({
      template: templateBuffer,
      record,
      layout,
    });

    await fs.writeFile(outputPath, certificateBuffer);

    files.push({
      index,
      file_name: fileName,
      full_name: String(record[layout.nameField ?? 'ho_ten'] ?? '').trim(),
      identifier: layout.filenameField
        ? String(record[layout.filenameField] ?? '').trim() || null
        : null,
    });
  }

  const manifest = {
    job_id: jobId,
    created_at: new Date().toISOString(),
    total_records: records.length,
    generated_count: files.length,
    output_dir: outputDirectory,
    template_path: templatePath,
    data_path: dataPath,
    layout,
    files,
  };

  await fs.writeFile(
    path.join(outputDirectory, 'manifest.json'),
    JSON.stringify(manifest, null, 2),
  );

  console.log(JSON.stringify(manifest, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
