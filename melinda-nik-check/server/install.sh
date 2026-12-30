#!/bin/bash
# As root on the VPS: puts the service and the setup command in place. The keys are typed later with: cek-nik-setup
set -e
here="$(cd "$(dirname "$0")" && pwd)"
umask 077
mkdir -p /etc/cek-nik
if [ ! -f /etc/cek-nik/settings.json ]; then
    secret="$(sed -n 's/^PATIENT_NIK_BPJS_SECRET=//p' /var/www/dokterdibya/staff/backend/.env)"
    [ ${#secret} -ge 32 ] || { echo 'PATIENT_NIK_BPJS_SECRET is missing in .env'; exit 1; }
    printf '{ "portalUrl": "http://127.0.0.1:3000", "portalSecret": "%s" }\n' "$secret" > /etc/cek-nik/settings.json
fi
install -m 644 "$here/cek-nik.service" /etc/systemd/system/cek-nik.service
install -m 755 "$here/cek-nik-setup" /usr/local/sbin/cek-nik-setup
systemctl daemon-reload
echo 'Installed. Next: cek-nik-setup'
