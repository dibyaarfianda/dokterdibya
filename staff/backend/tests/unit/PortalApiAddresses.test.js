const fs = require('fs');
const path = require('path');
const { isPatientAllowedRoute, isPatientAuthBootstrapRoute } = require('../../security/patientRouteAccess');
const exceptions = require('../fixtures/portal-api-exceptions');

// Every address a patient portal page calls must be allowed by the patient route guard, or the server
// answers 403 and the feature silently shows nothing (pop ups, Riwayat Kunjungan and saldo in 2026).
// The request method cannot be read reliably from the source, so "allowed for some method" passes.
const publicRoot = path.resolve(__dirname, '../../../../public');
const SKIP_FOLDERS = new Set(['node_modules', 'vendor', 'lib']);
const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];
const REASONS = ['public', 'prefix', 'unused page', 'known bug'];

function collect() {
    const found = new Map();
    const add = (address, full) => {
        if (!found.has(address)) found.set(address, new Set());
        found.get(address).add(path.relative(publicRoot, full).replace(/\\/g, '/'));
    };
    (function walk(folder) {
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
            const full = path.join(folder, entry.name);
            if (entry.isDirectory()) {
                if (!SKIP_FOLDERS.has(entry.name)) walk(full);
            } else if (/\.(js|html)$/.test(entry.name)) {
                const source = fs.readFileSync(full, 'utf8');
                const pattern = /\/api\/[A-Za-z0-9_\-\/.${}()\[\]'+ ]*/g;
                let match;
                while ((match = pattern.exec(source))) {
                    const address = match[0]
                        .replace(/\$\{[^}]*\}/g, 'x1')
                        .replace(/['"`+ ].*$/, '')
                        .replace(/[).,\]]+$/, '');
                    if (address.length < 6) continue;
                    add(address, full);
                }
                // A base kept in a constant and extended later: NAME + '/x' or `${NAME}/x`.
                const constant = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*['"`](\/api\/[A-Za-z0-9_\-\/]*)['"`]/g;
                while ((match = constant.exec(source))) {
                    const [, name, base] = match;
                    const escaped = name.replace(/\$/g, '\\$');
                    const use = new RegExp(
                        '(?:\\$\\{' + escaped + '\\}|\\b' + escaped + '\\s*\\+\\s*[\'"`])(\\/[A-Za-z0-9_\\-\\/.${}]*)', 'g');
                    let extended;
                    while ((extended = use.exec(source))) {
                        const tail = extended[1].replace(/\$\{[^}]*\}/g, 'x1');
                        if (tail.length > 1) add(base + tail, full);
                    }
                }
            }
        }
    })(publicRoot);
    return found;
}

function passes(address) {
    const bare = address.replace(/\/$/, '');
    const variants = [address, bare, address + 'x1', bare + '/x1'];
    return variants.some(variant => METHODS.some(method =>
        isPatientAllowedRoute(method, variant) || isPatientAuthBootstrapRoute(method, variant)));
}

describe('addresses called by patient portal pages', () => {
    const found = collect();
    const refused = [...found.keys()].filter(address => !passes(address));

    test('the scan sees the portal', () => {
        expect(found.size).toBeGreaterThan(100);
        expect(found.has('/api/patient/visits')).toBe(true);
    });

    test('every address is allowed for patients or listed as an exception', () => {
        const unlisted = refused
            .filter(address => !exceptions[address])
            .map(address => `${address} <= ${[...found.get(address)].join(', ')}`);
        expect(unlisted).toEqual([]);
    });

    test('every exception is still needed', () => {
        const stale = Object.keys(exceptions).filter(address => !refused.includes(address));
        expect(stale).toEqual([]);
    });

    test('every exception has a known reason and a note', () => {
        for (const [address, entry] of Object.entries(exceptions)) {
            expect([address, REASONS.includes(entry.reason)]).toEqual([address, true]);
            expect([address, typeof entry.note === 'string' && entry.note.length > 10]).toEqual([address, true]);
        }
    });
});
