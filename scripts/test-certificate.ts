import { generateCertificate } from '../src/common/utils/certificate.util';
import * as fs from 'fs';
import * as path from 'path';

async function main() {
    const names = [
        'LÊ AN',
        'NGUYỄN THÁI MINH THÔNG',
        'HOÀNG PHAN HUYỀN NỮ TÔN NỮ LONG LANH'
    ];

    for (let i = 0; i < names.length; i++) {
        const name = names[i];
        console.log(`Generating certificate for: ${name}`);

        try {
            const buffer = await generateCertificate(name);
            const outputPath = path.join(process.cwd(), `test_cert_${i + 1}.png`);
            fs.writeFileSync(outputPath, buffer);
            console.log(`Saved to ${outputPath}`);
        } catch (error) {
            console.error(`Failed to generate certificate for ${name}:`, error);
        }
    }
}

main().catch(console.error);
