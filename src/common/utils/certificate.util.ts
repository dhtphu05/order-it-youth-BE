import { createCanvas, loadImage, registerFont, Canvas } from 'canvas';
import * as path from 'path';

// Register the provided font
const fontPath = path.join(
    process.cwd(),
    'assets',
    'fonts',
    'BricolageGrotesque-Medium.ttf',
);
registerFont(fontPath, { family: 'BricolageGrotesque' });

/**
 * Adjusts the font size to prevent text overflow in the given canvas width bounds.
 * Modifies the context's font setting to measure the text and returns the optimal size.
 *
 * @param ctx The CanvasRenderingContext2D to use for measuring.
 * @param text The string to measure.
 * @param initialSize The baseline font size.
 * @param maxWidth The maximum visual width in pixels that the text can occupy.
 * @returns The adjusted font size in pixels.
 */
function getAdjustedFontSize(
    ctx: any,
    text: string,
    initialSize: number,
    maxWidth: number,
): number {
    let fontSize = initialSize;
    ctx.font = `${fontSize}px "BricolageGrotesque"`;
    let textWidth = ctx.measureText(text).width;

    // Reduce font size until it fits within maxWidth
    while (textWidth > maxWidth && fontSize > 15) {
        fontSize -= 2;
        ctx.font = `${fontSize}px "BricolageGrotesque"`;
        textWidth = ctx.measureText(text).width;
    }

    // Backup heuristic if the name is unusually long (as requested, > 25 characters)
    if (text.length > 25) {
        const overflowChars = text.length - 25;
        // Decrease the font size slightly based on string length, while keeping it at the adjusted measure limit or lower
        const lengthBasedSize = Math.max(
            15,
            initialSize - Math.floor(overflowChars * 1.5),
        );
        fontSize = Math.min(fontSize, lengthBasedSize);
    }

    return fontSize;
}

/**
 * Generates a certificate image with the user's name printed on it.
 *
 * @param name The name to be displayed on the certificate.
 * @returns A Promise that resolves to a Buffer containing the PNG formatted image data.
 */
export async function generateCertificate(name: string): Promise<Buffer> {
    // Load the base certificate image
    const imagePath = path.join(
        process.cwd(),
        'assets',
        'images',
        'base_cert.png',
    );
    const image = await loadImage(imagePath);

    // Initialize canvas based on the image size
    const canvas = createCanvas(image.width, image.height); // Dimensions match the base cert (1000x707)
    const ctx = canvas.getContext('2d');

    // Draw the background image onto the canvas
    ctx.drawImage(image, 0, 0, image.width, image.height);

    // Format the name: uppercase, stripped of leading/trailing spaces
    const formattedName = name.trim().toUpperCase();

    // Typography settings
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#000000';

    // Coordinate setup based on requirements
    const x = image.width / 2;
    const y = 685; // Lowered slightly more to balance the larger font
    const initialFontSize = 95; // Increased base font size slightly more

    // Set up boundaries allowing padding (e.g. 50px buffer on each side, so width - 100)
    const maxWidth = image.width - 300; // Tweaked padding so it doesn't compress too early

    // Determine optimal font size to prevent overflow for long names
    const finalFontSize = getAdjustedFontSize(
        ctx,
        formattedName,
        initialFontSize,
        maxWidth,
    );

    // Apply exact typo configurations before text writing
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#000000';
    ctx.font = `${finalFontSize}px "BricolageGrotesque"`;

    // Draw the name onto the canvas at calculated coordinates
    ctx.fillText(formattedName, x, y);

    // Return the resulting image as a node Buffer formatted as PNG
    return canvas.toBuffer('image/png', { compressionLevel: 3, filters: Canvas.PNG_FILTER_NONE });
}
