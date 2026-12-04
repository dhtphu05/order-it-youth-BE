import { generateCertificate } from './certificate.util';

describe('Certificate Generator Utility', () => {
    it('should generate certificates for different name lengths', async () => {
        const names = [
            'LÊ AN', // Short
            'NGUYỄN THÁI MINH THÔNG', // Medium
            'HOÀNG PHAN HUYỀN NỮ TÔN NỮ LONG LANH', // Extremely long
        ];

        for (const name of names) {
            const buffer = await generateCertificate(name);
            expect(buffer.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
        }
    }, 30000); // Allow 30 seconds since font and image loading might take a bit
});
