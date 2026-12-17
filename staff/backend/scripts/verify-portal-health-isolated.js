// Portal health (stage 1) - explicit opt-in check on real MariaDB (run on the VPS as root).
// Creates a unique portal_health_qa_* database, runs migration 20261218_portal_health.sql twice inside it,
// calls the real recorder and alert services with a fake Telegram sender, then drops that database (also on
// failure). Never reads or writes dibyaklinik and never sends a real Telegram message.
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
const req = Module.createRequire(root + '/package.json');
const mysql = req('mysql2/promise');

const PREFIX = 'portal_health_qa_';
const qaName = PREFIX + Date.now();
const safeName = () => qaName.startsWith(PREFIX) && /^portal_health_qa_\d+$/.test(qaName);
if (!safeName()) {
    console.error('FAIL safety: unsafe QA database name ' + qaName);
    process.exit(1);
}
const socket = '/run/mysqld/mysqld.sock';
const ON = { PORTAL_HEALTH_ALERTS: 'true', PORTAL_ALERT_TELEGRAM_BOT_TOKEN: 'qa', PORTAL_ALERT_TELEGRAM_CHAT_ID: 'qa' };

process.env.NODE_ENV = 'test'; // no timers, no cron
const portalHealth = require('../services/PortalHealth');
const alerts = require('../services/PortalHealthAlerts');

let failed = 0;
function check(name, ok, detail = '') {
    if (ok) console.log('ok   ' + name);
    else { failed += 1; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

function dayOffset(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return portalHealth.wibDay(d);
}

async function main() {
    let admin = null;
    let pool = null;
    let created = false;
    try {
        admin = await mysql.createConnection({ user: 'root', socketPath: socket, multipleStatements: true });
        await admin.query('CREATE DATABASE `' + qaName + '`');
        created = true;
        pool = mysql.createPool({ user: 'root', socketPath: socket, database: qaName, timezone: '+07:00', connectionLimit: 5 });
        const migration = fs.readFileSync(path.join(root, 'migrations', '20261218_portal_health.sql'), 'utf8');
        const migrate = await mysql.createConnection({ user: 'root', socketPath: socket, database: qaName, multipleStatements: true });
        try {
            await migrate.query(migration);
            await migrate.query(migration);
            check('1 migration runs twice', true);
        } finally {
            await migrate.end();
        }

        const today = dayOffset(0);
        const rowsOf = async (kind, key) => (await pool.query(
            'SELECT * FROM portal_health_daily WHERE day = ? AND kind = ? AND route_key = ?', [today, kind, key]))[0];
        const insert = (day, kind, key, count) => pool.query(
            `INSERT INTO portal_health_daily (day, kind, method, route_key, count, first_seen_at, last_seen_at, sample)
             VALUES (?, ?, 'GET', ?, ?, NOW(), NOW(), '/patient-menu.html')`, [day, kind, key, count]);
        const sender = () => { const texts = []; const send = async text => { texts.push(text); return true; }; send.texts = texts; return send; };
        const run = send => alerts.processAlerts({ db: pool, send, env: ON });

        // 2 recorder: add up within a flush and across flushes
        portalHealth._reset();
        portalHealth.record(portalHealth.KINDS.OK, 'GET', '/api/qa/flush/1');
        portalHealth.record(portalHealth.KINDS.OK, 'GET', '/api/qa/flush/2');
        await portalHealth.flush(pool);
        let rows = await rowsOf('ok', '/api/qa/flush/:id');
        const firstSeen = rows[0] && String(rows[0].first_seen_at);
        check('2a two records, one row, count 2', rows.length === 1 && rows[0].count === 2, JSON.stringify(rows));
        portalHealth.record(portalHealth.KINDS.OK, 'GET', '/api/qa/flush/3');
        await portalHealth.flush(pool);
        rows = await rowsOf('ok', '/api/qa/flush/:id');
        check('2b second flush adds to the same row', rows.length === 1 && rows[0].count === 3 && String(rows[0].first_seen_at) === firstSeen, JSON.stringify(rows));

        // 3 first-ever refused key: one message, then none
        await insert(today, 'refused', '/api/qa/first', 1);
        let send = sender();
        await run(send);
        rows = await rowsOf('refused', '/api/qa/first');
        check('3a first-ever refused alerts', send.texts.length === 1 && /server menolak GET \/api\/qa\/first \(dari \/patient-menu\.html\)/.test(send.texts[0]) && !!rows[0].alerted_at, send.texts.join(' | '));
        send = sender();
        await run(send);
        check('3b second run sends nothing', send.texts.length === 0, send.texts.join(' | '));

        // 4 refused key already seen yesterday: silent
        await insert(dayOffset(-1), 'refused', '/api/qa/old', 4);
        await insert(today, 'refused', '/api/qa/old', 1);
        send = sender();
        await run(send);
        check('4 key seen on an earlier day does not alert', send.texts.length === 0, send.texts.join(' | '));

        // 5 server_error threshold
        await insert(today, 'server_error', '/api/qa/boom', 2);
        send = sender();
        await run(send);
        check('5a server_error count 2 is silent', send.texts.length === 0, send.texts.join(' | '));
        await pool.query("UPDATE portal_health_daily SET count = 3 WHERE kind = 'server_error' AND route_key = '/api/qa/boom'");
        send = sender();
        await run(send);
        check('5b server_error count 3 alerts', send.texts.length === 1 && /server gagal menjawab GET \/api\/qa\/boom, 3 kali/.test(send.texts[0]), send.texts.join(' | '));

        // 6 refused_other never alerts
        await insert(today, 'refused_other', '/api/qa/probe', 50);
        send = sender();
        await run(send);
        check('6 refused_other never alerts', send.texts.length === 0, send.texts.join(' | '));

        // 7 two runs at once: one message
        await insert(today, 'not_found', '/api/qa/race', 3);
        send = sender();
        await Promise.all([run(send), run(send), run(send)]);
        check('7 concurrent runs send one message', send.texts.length === 1, send.texts.join(' | '));

        // 8 daily limit: 3 alerts so far today; 12 more candidates
        const before = (await pool.query("SELECT count FROM portal_health_daily WHERE day = ? AND kind = 'alert_count'", [today]))[0][0].count;
        for (let i = 0; i < 12; i += 1) await insert(today, 'refused', '/api/qa/many/' + String.fromCharCode(97 + i), 1);
        send = sender();
        await run(send);
        const after = (await pool.query("SELECT count FROM portal_health_daily WHERE day = ? AND kind = 'alert_count'", [today]))[0][0].count;
        const normal = send.texts.filter(text => /server menolak/.test(text)).length;
        const more = send.texts.filter(text => /Sisanya ada di ringkasan/.test(text)).length;
        check('8 at most 10 alerts a day, then one "sisanya" line', before === 3 && normal === 10 - before && more === 1 && after === before + 12,
            JSON.stringify({ before, after, normal, more }));

        // 9 daily summary: once, for yesterday
        send = sender();
        const tomorrowMorning = new Date(); tomorrowMorning.setDate(tomorrowMorning.getDate() + 1);
        const first = await alerts.sendDailySummary({ db: pool, send, env: ON, now: tomorrowMorning });
        const second = await alerts.sendDailySummary({ db: pool, send, env: ON, now: tomorrowMorning });
        check('9 summary is sent once', first === true && second === false && send.texts.length === 1
            && /^Ringkasan portal pasien /.test(send.texts[0]) && !/alert_count|summary_sent|\bok\b/.test(send.texts[0]), send.texts.join(' | ').slice(0, 300));

        // 10 purge
        await insert(dayOffset(-91), 'ok', '/api/qa/ancient', 1);
        await insert(dayOffset(-89), 'ok', '/api/qa/recent', 1);
        await alerts.purgeOld({ db: pool });
        const [left] = await pool.query("SELECT route_key FROM portal_health_daily WHERE route_key IN ('/api/qa/ancient', '/api/qa/recent')");
        check('10 purge removes 91 days old, keeps 89', left.length === 1 && left[0].route_key === '/api/qa/recent', JSON.stringify(left));

        // CLI query shape (same statement as scripts/portal-health.js show)
        const [shown] = await pool.query(
            `SELECT day, kind FROM portal_health_daily WHERE day > DATE_SUB(CURDATE(), INTERVAL ? DAY) AND kind NOT IN (?)`,
            [2, ['alert_count', 'summary_sent', 'ok']]);
        check('11 show query runs and hides bookkeeping', shown.length > 0 && shown.every(row => !['alert_count', 'summary_sent', 'ok'].includes(row.kind)));
    } catch (error) {
        failed += 1;
        console.log('FAIL unexpected error :: ' + (error && error.message || error));
    } finally {
        try { if (pool) await pool.end(); } catch (_e) { /* dropping anyway */ }
        try {
            if (created && safeName()) {
                await admin.query('DROP DATABASE IF EXISTS `' + qaName + '`');
                console.log('Isolated QA database removed: ' + qaName);
            }
        } catch (error) {
            failed += 1;
            console.log('FAIL cleanup :: ' + (error && error.message || error));
        }
        try { if (admin) await admin.end(); } catch (_e) { /* exiting */ }
    }
    return failed;
}

main().then(count => {
    console.log(count ? `${count} check(s) FAILED` : 'All checks passed');
    process.exit(count ? 1 : 0);
});
