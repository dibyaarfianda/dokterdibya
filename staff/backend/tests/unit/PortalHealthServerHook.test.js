const fs = require('fs');
const path = require('path');

const server = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8').replace(/\r\n/g, '\n');
const start = server.indexOf('PATIENT ACCESS BLOCKER');
const blocker = server.slice(start, server.indexOf('END PATIENT ACCESS BLOCKER', start));

// server.js cannot be started in a unit test, so this pins where the recorder is called.
describe('portal health hooks in the patient access blocker', () => {
    test('patient requests are marked and their outcome recorded without awaiting', () => {
        expect(blocker).toMatch(/req\.isPatientRequest = true/);
        expect(blocker).toMatch(/res\.on\('finish'/);
        expect(blocker).toMatch(/res\.statusCode >= 500 && res\.statusCode !== 503/);
        expect(blocker).toMatch(/res\.statusCode < 400/);
        expect((blocker.match(/portalHealth\.record\(/g) || []).length).toBe(3);
        expect(server).not.toMatch(/await portalHealth\.record/);
    });

    test('only the "route not allowed" answer is recorded as refused', () => {
        const refusal = blocker.slice(blocker.indexOf('Patient attempted staff route access'));
        expect(refusal).toMatch(/isFromPortal\(req\) \? KINDS\.REFUSED : KINDS\.REFUSED_OTHER/);
        expect(refusal).toMatch(/refererPath\(req\)/);
        const beforeWhitelistCheck = blocker.slice(0, blocker.indexOf('Check if route is whitelisted'));
        expect(beforeWhitelistCheck).not.toMatch(/KINDS\.REFUSED/);
    });

    test('unmatched routes are recorded just before the 404 handler', () => {
        const hook = server.indexOf('KINDS.NOT_FOUND');
        const handler = server.indexOf('app.use(notFoundHandler)');
        expect(hook).toBeGreaterThan(-1);
        expect(hook).toBeLessThan(handler);
        expect(server.slice(hook - 200, handler)).toMatch(/req\.isPatientRequest/);
        expect(server.slice(hook, handler)).toMatch(/next\(\)/);
    });

    test('the scheduler is started with the other schedulers', () => {
        expect(server).toContain("require('./services/PortalHealthScheduler').initScheduler()");
    });
});

describe('portal health CLI', () => {
    const cli = fs.readFileSync(path.join(__dirname, '../../scripts/portal-health.js'), 'utf8');

    test('offers show and telegram-test and never prints the Telegram values', () => {
        expect(cli).toMatch(/'show'/);
        expect(cli).toMatch(/'telegram-test'/);
        expect(cli).not.toMatch(/console\.log\([^)]*(BOT_TOKEN|CHAT_ID)/);
    });
});
