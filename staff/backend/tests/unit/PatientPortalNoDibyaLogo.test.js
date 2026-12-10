const fs = require('fs');
const path = require('path');

const PUBLIC_DIR = path.resolve(__dirname, '../../../../public');
const FORBIDDEN = /(logo-dokter-dibya|dibya-logo|dokterdibya-logo|dokterdibya-white|logo-dibya|dibyablacklogo|DIBYA\.svg|dokterDIBYA\.svg|db-logo\.png|db-black\.svg|db-white\.svg|images\/logo-white\.svg)/;
const SKIP_DIRS = new Set(['node_modules', 'vendor']);

function walk(dir, out) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), out);
        } else if (/\.(html|js|webmanifest)$/.test(entry.name) && !/\.min\.js$/.test(entry.name)) {
            out.push(path.join(dir, entry.name));
        }
    }
    return out;
}

describe('patient portal has no dr. Dibya logo references', () => {
    test('no public html/js/webmanifest file references a Dibya logo file', () => {
        const offenders = [];
        for (const file of walk(PUBLIC_DIR, [])) {
            const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
            lines.forEach((line, i) => {
                if (FORBIDDEN.test(line)) offenders.push(`${path.relative(PUBLIC_DIR, file)}:${i + 1}`);
            });
        }
        expect(offenders).toEqual([]);
    });

    test('Klinik Privat visit location has no logo', () => {
        const { VISIT_LOCATION_CONFIG } = require('../../constants/visitLocations');
        expect(VISIT_LOCATION_CONFIG.klinik_private.logo).toBeNull();
    });
});
