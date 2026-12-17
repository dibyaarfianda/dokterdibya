#!/usr/bin/env node
/**
 * Patient portal health: read the recorded request outcomes, or send a Telegram test message.
 * Spec: docs/superpowers/specs/2026-12-17-portal-problem-detection-design.md
 *
 * Usage (from staff/backend):
 *   node scripts/portal-health.js show [--days 2] [--ok]
 *   node scripts/portal-health.js telegram-test
 *
 * Read-only apart from the test message. Never prints the Telegram values.
 */
require('dotenv').config({ quiet: true });

const BOOKKEEPING = ['alert_count', 'summary_sent'];

function option(args, name, fallback) {
    const index = args.indexOf(name);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

function stamp(value) {
    const d = new Date(value);
    const two = n => String(n).padStart(2, '0');
    return `${two(d.getHours())}.${two(d.getMinutes())}`;
}

function dayText(value) {
    const d = new Date(value);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function show(args) {
    const db = require('../db');
    const days = Math.max(1, Number.parseInt(option(args, '--days', '2'), 10) || 2);
    const hidden = args.includes('--ok') ? BOOKKEEPING : [...BOOKKEEPING, 'ok'];
    try {
        const [rows] = await db.query(
            `SELECT day, kind, method, route_key, count, first_seen_at, last_seen_at, sample, alerted_at
             FROM portal_health_daily
             WHERE day > DATE_SUB(CURDATE(), INTERVAL ? DAY) AND kind NOT IN (?)
             ORDER BY day DESC, kind, count DESC`,
            [days, hidden]
        );
        if (!rows.length) console.log('Tidak ada catatan.');
        for (const row of rows) {
            console.log([
                dayText(row.day), row.kind.padEnd(13), row.method.padEnd(6), row.route_key,
                `${row.count}x`, `${stamp(row.first_seen_at)}-${stamp(row.last_seen_at)}`,
                row.sample ? `dari ${row.sample}` : '', row.alerted_at ? '[peringatan terkirim]' : ''
            ].filter(Boolean).join('  '));
        }
    } finally {
        await db.end();
    }
}

async function telegramTest() {
    const alerts = require('../services/PortalHealthAlerts');
    if (!alerts.alertsEnabled()) {
        console.log('Peringatan belum aktif: PORTAL_HEALTH_ALERTS=true dan dua nilai Telegram harus diisi.');
        process.exitCode = 1;
        return;
    }
    const sent = await alerts.sendTelegram('Tes peringatan portal pasien.');
    console.log(sent ? 'terkirim' : 'gagal');
    if (!sent) process.exitCode = 1;
}

async function main() {
    const [command, ...args] = process.argv.slice(2);
    if (command === 'show') return show(args);
    if (command === 'telegram-test') return telegramTest();
    console.log('Pakai: node scripts/portal-health.js show [--days N] [--ok] | telegram-test');
    process.exitCode = 1;
}

main().catch(error => {
    console.error('Gagal:', error && error.code ? error.code : 'kesalahan tidak dikenal');
    process.exitCode = 1;
});
