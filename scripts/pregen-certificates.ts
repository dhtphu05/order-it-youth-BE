import * as fs from 'fs';
import * as path from 'path';
import { generateCertificate } from '../src/common/utils/certificate.util';

// Load JSON data
const jsonPath = path.join(process.cwd(), 'src', 'donations', 'donations.json');
const rawData = fs.readFileSync(jsonPath, 'utf-8');
const parsedData = JSON.parse(rawData);

const donors = parsedData.data;
const outputDir = path.join(process.cwd(), 'public', 'certificates');

async function main() {
    // Ensure output directory exists
    if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
    }

    console.log(`Found ${donors.length} donors. Starting prep-generation...`);

    let count = 0;
    for (const donor of donors) {
        try {
            if (!donor.student_name || !donor.id) continue;

            const buffer = await generateCertificate(donor.student_name);
            const outputPath = path.join(outputDir, `certificate-${donor.id}.png`);

            fs.writeFileSync(outputPath, buffer);
            count++;

            if (count % 10 === 0) {
                console.log(`Generated ${count}/${donors.length} certificates...`);
            }
        } catch (e) {
            console.error(`Failed to generate for donor ${donor.id}:`, e);
        }
    }

    console.log(`\n✅ Successfully generated ${count} certificates in ${outputDir}`);
}

main().catch(console.error);
