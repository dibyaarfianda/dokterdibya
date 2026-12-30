// Pertanyaan di layar. Jawaban rahasia tampil sebagai bintang.
'use strict';

const queue = [];
let wake = null;
let ended = false;
const notify = () => { if (wake) { wake(); wake = null; } };
function startInput() {
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (text) => { queue.push(...text.replace(/\x1b\[20[01]~/g, '').replace(/\r\n/g, '\n')); notify(); });
    process.stdin.on('end', () => { ended = true; notify(); });
}
function quit(code) {
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.exit(code);
}
async function ask(label, secret = false) {
    process.stdout.write(`${label}: `);
    let value = '';
    for (;;) {
        while (!queue.length) {
            if (ended) return value.trim();
            await new Promise((resolve) => { wake = resolve; });
        }
        const char = queue.shift();
        if (char === '\u0003') { process.stdout.write('\n'); quit(1); }
        if (char === '\n' || char === '\r') { process.stdout.write('\n'); return value.trim(); }
        if (char === '\u007f' || char === '\b') {
            if (value) { value = value.slice(0, -1); process.stdout.write('\b \b'); }
        } else if (char >= ' ') {
            value += char;
            process.stdout.write(secret ? '*' : char);
        }
    }
}

module.exports = { ask, quit, startInput };
