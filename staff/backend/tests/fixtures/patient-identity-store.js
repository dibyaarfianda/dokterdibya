'use strict';

/** A tiny patients + patient_identities store behind the SQL the service really sends. */
function fakeDb({ patients = {}, identities = {} } = {}) {
    const calls = [];
    const db = {
        calls, patients, identities, committed: 0, rolledBack: 0,
        async query(sql, params) {
            calls.push({ sql, params });
            const none = { bpjs_claim: null, bpjs_name: null, bpjs_birth_date: null, bpjs_result: null, bpjs_checked_at: null };
            const byClaim = ref => Object.values(identities).find(r => r.bpjs_claim === ref);
            if (/^SELECT pi\.patient_id, pi\.nik/.test(sql)) {
                return [Object.entries(identities).map(([id, r]) => ({ ...patients[id], ...r, patient_id: id }))
                    .filter(r => r.bpjs_consent_at && r.owner === 'self' && r.nik && r.birth_date && (!r.staff_checked_at || r.checked_name !== r.full_name || r.checked_birth_date !== r.birth_date)
                        && r.bpjs_next_at <= params[0] && (r.bpjs_attempts || 0) < 10
                        && (!r.bpjs_result || r.bpjs_name !== r.full_name || r.bpjs_birth_date !== r.birth_date))];
            }
            if (/SET bpjs_consent_at = \?/.test(sql)) {
                Object.assign(identities[params[2]], none, { bpjs_consent_at: params[0], bpjs_next_at: params[1] });
                return [{ affectedRows: 1 }];
            }
            if (/SET bpjs_consent_at = NULL/.test(sql)) {
                Object.assign(identities[params[0]], none, { bpjs_consent_at: null });
                return [{ affectedRows: 1 }];
            }
            if (/SET bpjs_claim = \?/.test(sql)) {
                const [bpjs_claim, bpjs_attempts, bpjs_next_at, bpjs_name, bpjs_birth_date, id, nik] = params;
                const r = identities[id];
                if (r.nik !== nik || !r.bpjs_consent_at) return [{ affectedRows: 0 }];
                Object.assign(r, { bpjs_claim, bpjs_attempts, bpjs_next_at, bpjs_name, bpjs_birth_date, bpjs_result: null, bpjs_checked_at: null });
                return [{ affectedRows: 1 }];
            }
            if (/SET bpjs_claim = NULL WHERE/.test(sql)) {
                const r = byClaim(params[0]);
                if (r) r.bpjs_claim = null;
                return [{ affectedRows: r ? 1 : 0 }];
            }
            if (/SET bpjs_result = \?/.test(sql)) {
                const r = byClaim(params[2]);
                if (r) Object.assign(r, { bpjs_result: params[0], bpjs_checked_at: params[1], bpjs_claim: null });
                return [{ affectedRows: r ? 1 : 0 }];
            }
            if (/FROM patients WHERE id/.test(sql)) {
                const p = patients[params[0]];
                return [p ? [{ id: params[0], ...p }] : []];
            }
            if (/WHERE p\.id IN \(\?\)/.test(sql)) {
                return [params[0].filter(id => patients[id]).map(id => ({ id, ...patients[id], ...identities[id], nik: undefined }))];
            }
            if (/WHERE nik = \?/.test(sql)) {
                return [Object.entries(identities).filter(([id, r]) => r.nik === params[0] && r.owner === 'self' && id !== params[1])
                    .map(([patient_id]) => ({ patient_id }))];
            }
            if (/FROM patient_identities WHERE patient_id/.test(sql)) return [identities[params[0]] ? [{ ...identities[params[0]] }] : []];
            if (/INSERT INTO patient_identities/.test(sql)) {
                identities[params[0]] = { nik: params[1], owner: params[2], no_nik_reason: params[3], entered_by_staff: params[4], change_count: 0, change_day: null };
            } else if (/SET nik = \?/.test(sql)) {
                const [nik, owner, no_nik_reason, entered_by_staff, change_day, change_count, id] = params;
                identities[id] = { nik, owner, no_nik_reason, entered_by_staff, change_day, change_count };
            } else if (/SET staff_checked_by = \?/.test(sql)) {
                const [staff_checked_by, staff_checked_at, staff_check_method, checked_name, checked_birth_date, id] = params;
                Object.assign(identities[id], { staff_checked_by, staff_checked_at, staff_check_method, checked_name, checked_birth_date });
            } else if (/UPDATE patients SET birth_date/.test(sql)) {
                Object.assign(patients[params[2]], { birth_date: params[0], age: params[1] });
            } else throw new Error(`unexpected SQL: ${sql}`);
            return [{ affectedRows: 1 }];
        },
        async getConnection() {
            return {
                query: db.query,
                beginTransaction: async () => {}, release: () => {},
                commit: async () => { db.committed += 1; }, rollback: async () => { db.rolledBack += 1; }
            };
        }
    };
    return db;
}

module.exports = { fakeDb };
