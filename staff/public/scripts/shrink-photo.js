// Shrinks a camera photo on the phone before it is uploaded. Originals of 3-8 MB took 20-117 s
// on the clinic uplink; the server still writes the final picture, so this only cuts the wait.
// Every failure returns the file as it was: a photo is never lost because it could not be shrunk.
export const SHRINK_MAX_SIDE = 1600;
export const SHRINK_QUALITY = 0.8;
const SHRINK_TIME_LIMIT_MS = 15000;

export function targetSize(width, height, maxSide = SHRINK_MAX_SIDE) {
    if (!(width > 0) || !(height > 0)) return null;
    const scale = Math.min(1, maxSide / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function decodeWithImageElement(file) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const image = new Image();
        image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
        image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
        image.src = url;
    });
}

async function decode(file) {
    if (typeof createImageBitmap === 'function') {
        try {
            // The camera's rotation is applied here, so the picture is upright without its metadata.
            return await createImageBitmap(file, { imageOrientation: 'from-image' });
        } catch (_e) { /* fall through to <img> */ }
    }
    return decodeWithImageElement(file);
}

async function shrink(file) {
    const picture = await decode(file);
    const size = targetSize(picture.width || picture.naturalWidth, picture.height || picture.naturalHeight);
    if (!size) return file;
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    canvas.getContext('2d').drawImage(picture, 0, 0, size.width, size.height);
    if (typeof picture.close === 'function') picture.close();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', SHRINK_QUALITY));
    canvas.width = 0;
    canvas.height = 0;
    return blob && blob.size > 0 && blob.size < file.size ? blob : file;
}

export function shrinkPhoto(file) {
    if (!file || typeof document === 'undefined' || !document) return Promise.resolve(file);
    const limit = new Promise((resolve) => setTimeout(() => resolve(file), SHRINK_TIME_LIMIT_MS));
    return Promise.race([shrink(file).catch(() => file), limit]);
}
