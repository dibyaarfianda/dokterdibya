#!/usr/bin/env node
'use strict';

// A new password for one staff account, typed by a person at the terminal (never an argument, never printed).
// On the server: ganti-password-staf <id akun> [sementara]
// sementara: the panel asks for another password right after the first login.
// Same rules as "Profil" in the panel; signs the Inbox Pasien phones of the account out too.
const path = require('path');

const MIN_LENGTH = 6;

async function setStaffPassword({ db, bcrypt, devices, askHidden, print }, staffId, temporary = false) {
    const [[user]] = await db.query(
        "SELECT new_id, name FROM users WHERE new_id = ? AND user_type = 'staff' AND is_active = 1", [staffId]);
    if (!user) {
        print('Akun staf tidak ditemukan atau tidak aktif. Tidak ada yang diubah.');
        return false;
    }
    print(`Password baru untuk ${user.name}. Ketikan tidak terlihat di layar.`);
    const password = await askHidden('Password baru: ');
    if (password.length < MIN_LENGTH) {
        print(`Password minimal ${MIN_LENGTH} karakter. Tidak ada yang diubah.`);
        return false;
    }
    if (await askHidden('Ulangi password baru: ') !== password) {
        print('Kedua ketikan tidak sama. Tidak ada yang diubah.');
        return false;
    }
    const [result] = await db.query(
        'UPDATE users SET password_hash = ?, must_change_password = ? WHERE new_id = ?',
        [await bcrypt.hash(password, 10), temporary ? 1 : 0, user.new_id]);
    if (result.affectedRows !== 1) {
        print('Password gagal disimpan.');
        return false;
    }
    await devices.revokeAllAfterPasswordChange(user.new_id);
    print('Password sudah diganti. HP yang memakai Inbox Pasien perlu masuk lagi.');
    if (temporary) print('Ini password sementara: panel meminta password baru saat login pertama.');
    return true;
}

function askHidden(question) {
    const { stdin, stdout } = process;
    stdout.write(question);
    return new Promise((resolve, reject) => {
        let typed = '';
        const finish = (done, value) => {
            stdin.setRawMode(false);
            stdin.pause();
            stdin.removeListener('data', onData);
            stdout.write('\n');
            done(value);
        };
        const onData = chunk => {
            for (const char of chunk) {
                if (char === '\r' || char === '\n') return finish(resolve, typed);
                if (char === '\u0003') return finish(reject, new Error('Dibatalkan. Tidak ada yang diubah.'));
                if (char === '\u007f' || char === '\b') typed = typed.slice(0, -1);
                else if (char >= ' ') typed += char;
            }
        };
        stdin.setEncoding('utf8');
        stdin.setRawMode(true);
        stdin.resume();
        stdin.on('data', onData);
    });
}

async function main() {
    const [staffId, mode] = process.argv.slice(2);
    if (!staffId || (mode && mode !== 'sementara') || !process.stdin.isTTY) {
        console.log('Pakai: ssh -t dokterdibya ganti-password-staf <id akun> [sementara]');
        return false;
    }
    process.chdir(path.resolve(__dirname, '..'));
    require('dotenv').config({ quiet: true });
    return setStaffPassword({
        db: require('../db'),
        bcrypt: require('bcryptjs'),
        devices: require('../services/StaffInboxDevices').staffInboxDevices,
        askHidden,
        print: console.log
    }, staffId, mode === 'sementara');
}

if (require.main === module) {
    main().then(done => process.exit(done ? 0 : 1), error => {
        console.log(error.code || error.message);
        process.exit(1);
    });
}

module.exports = { setStaffPassword };
