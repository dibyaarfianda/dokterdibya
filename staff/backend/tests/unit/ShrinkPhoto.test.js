// The phone shrinks a shelf photo before the upload (slow uplinks made originals take 20-117 s);
// the server still writes the final WebP. A photo that cannot be shrunk is sent as it is.
const fs = require('fs');
const path = require('path');

const base = path.join(__dirname, '../../../public/scripts');
const read = (file) => fs.readFileSync(path.join(base, file), 'utf8').replace(/\r\n/g, '\n');

function loadModule(globals = {}) {
    const source = read('shrink-photo.js').replace(/^export /gm, '');
    const names = Object.keys(globals);
    const factory = new Function(...names, `${source}\nreturn { targetSize, shrinkPhoto, SHRINK_MAX_SIDE, SHRINK_QUALITY };`);
    return factory(...names.map((name) => globals[name]));
}

describe('shrink-photo: target size', () => {
    const { targetSize, SHRINK_MAX_SIDE, SHRINK_QUALITY } = loadModule();

    test('the long side becomes 1600 px, the ratio is kept', () => {
        expect(SHRINK_MAX_SIDE).toBe(1600);
        expect(SHRINK_QUALITY).toBe(0.8);
        expect(targetSize(4000, 3000)).toEqual({ width: 1600, height: 1200 });
        expect(targetSize(3000, 4000)).toEqual({ width: 1200, height: 1600 });
        expect(targetSize(4624, 2084)).toEqual({ width: 1600, height: 721 });
    });

    test('a small photo is never enlarged', () => {
        expect(targetSize(1280, 960)).toEqual({ width: 1280, height: 960 });
        expect(targetSize(1600, 1600)).toEqual({ width: 1600, height: 1600 });
    });

    test('a size that cannot be read gives null', () => {
        expect(targetSize(0, 100)).toBeNull();
        expect(targetSize(NaN, 100)).toBeNull();
        expect(targetSize(100, -1)).toBeNull();
    });
});

describe('shrink-photo: fallbacks', () => {
    const original = { size: 4000000, type: 'image/jpeg', name: 'IMG_1.jpg' };

    test('without canvas support the original file is returned', async () => {
        const { shrinkPhoto } = loadModule({ document: undefined, createImageBitmap: undefined });
        await expect(shrinkPhoto(original)).resolves.toBe(original);
    });

    test('a decode failure returns the original file', async () => {
        const { shrinkPhoto } = loadModule({
            createImageBitmap: () => Promise.reject(new Error('bad')),
            document: { createElement: () => { throw new Error('no dom'); } }
        });
        await expect(shrinkPhoto(original)).resolves.toBe(original);
    });

    test('a result that is not smaller is dropped for the original', async () => {
        const blob = { size: 5000000, type: 'image/jpeg' };
        const canvas = {
            getContext: () => ({ drawImage() {} }),
            toBlob: (done) => done(blob)
        };
        const { shrinkPhoto } = loadModule({
            createImageBitmap: () => Promise.resolve({ width: 4000, height: 3000, close() {} }),
            document: { createElement: () => canvas }
        });
        await expect(shrinkPhoto(original)).resolves.toBe(original);
    });

    test('a smaller JPEG is returned with the target size on the canvas', async () => {
        const blob = { size: 300000, type: 'image/jpeg' };
        const canvas = {
            getContext: () => ({ drawImage() {} }),
            toBlob: (done, type, quality) => { canvas.asked = { type, quality, width: canvas.width, height: canvas.height }; done(blob); }
        };
        const { shrinkPhoto } = loadModule({
            createImageBitmap: () => Promise.resolve({ width: 4000, height: 3000, close() {} }),
            document: { createElement: () => canvas }
        });
        const result = await shrinkPhoto(original);
        expect(result).toBe(blob);
        expect(canvas.asked).toEqual({ type: 'image/jpeg', quality: 0.8, width: 1600, height: 1200 });
    });
});

describe('stock opname page uses the shrunk photo', () => {
    const page = read('pages/stock-opname-page.js');

    test('the upload sends the shrunk file and keeps it for "Coba lagi"', () => {
        expect(page).toMatch(/import \{ shrinkPhoto \} from '\.\.\/shrink-photo\.js';/);
        const upload = page.slice(page.indexOf('function uploadPhoto('), page.indexOf('function retryPhoto('));
        expect(upload).toMatch(/shrinkPhoto\(file\)\.then\(/);
        expect(upload).toMatch(/state\.file = small;/);
        expect(page.slice(page.indexOf('function photosHtml('), page.indexOf('function renderPhotos('))).toContain('Menyiapkan foto');
    });

    test('the size check still runs on the file the camera gave', () => {
        const upload = page.slice(page.indexOf('function uploadPhoto('), page.indexOf('function retryPhoto('));
        expect(upload.indexOf('photoFileProblem(file)')).toBeLessThan(upload.indexOf('shrinkPhoto(file)'));
    });
});
