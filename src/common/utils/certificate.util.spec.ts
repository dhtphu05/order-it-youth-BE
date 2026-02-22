import { generateCertificate } from './certificate.util';
import * as fs from 'fs';
import * as path from 'path';

describe('Certificate Generator Utility', () => {
    it('should generate certificates for different name lengths', async () => {
        const names = [
            'LÊ AN', // Short
            'NGUYỄN THÁI MINH THÔNG', // Medium
            'HOÀNG PHAN HUYỀN NỮ TÔN NỮ LONG LANH', // Extremely long
        ];

        for (let i = 0; i < names.length; i++) {
            const name = names[i];
            console.log(`Generating certificate for: ${name}`);
            try {
                const buffer = await generateCertificate(name);
                expect(buffer).toBeDefined();

                const outputPath = path.join(process.cwd(), `test_cert_${i + 1}.png`);
                fs.writeFileSync(outputPath, buffer);
                console.log(`Saved certificate ${i + 1} to ${outputPath}`);
            } catch (error) {
                console.error(`Error generating certificate for ${name}:`, error);
                throw error;
            }
        }
    }, 30000); // Allow 30 seconds since font and image loading might take a bit
});
