# Operational & Finance Manager role — design

Date: 17 December 2026. Status: approach chosen by the user in chat ("Peran baru"), titles given by the user
("Feby sebagai Operational & Finance Manager, dr. Dibya sebagai Director").

## Why

Feby Kumalasari approves all clinic expenses. Her account had the doctor role (role_id 1, is_superadmin 1), so the
panel called her "Dokter" and treated her as a doctor in clinical acts.

## User decisions

- A new role, not only a label: full access for finance, stock and settings, without clinical acts.
- Titles shown in the panel: Feby = "Operational & Finance Manager", dr. Dibya = "Director".

## Approaches

- **New role + the superadmin flag (chosen).** Role `finance_manager` (id 27). The account keeps `is_superadmin = 1`,
  so every existing "superadmin" check keeps giving full access; the fixed doctor-only guards accept the role; clinical
  acts exclude it. Small, central change.
- New role without the flag, with every permission granted in Kelola Akses. Rejected: access administration, drug audit
  and the prepay package editor cannot be delegated, so the account would not have full access.
- Label only (role stays doctor). Rejected by the user.

## Design

- **Who is a finance manager:** `role_id = 27` AND `is_superadmin = 1`. The role alone gives nothing; Kelola Akses cannot
  set the flag and refuses role 27 as a job label.
- **Helpers** (`constants/roles.js`, mirrored in `staff/public/scripts/role-constants.js`): `isFinanceManager`,
  `isProtectedAccount` (doctor or finance manager), `isClinicalDoctor` (never the finance manager).
- **Allowed like the doctor:** everything behind `requireDoctorRole` / `requireDoctorRoleOnly` (Audit Obat, closing,
  payroll, demo portal, prescription templates), and everything that honours `is_superadmin`.
- **Not allowed (clinical):** "Periksa" does not start an examination; closing a pregnancy; answering Tanya Dokter;
  the doctor badge in patient chat; doctor lists (they read `users.role = 'dokter'`); surgery actions on the board.
- **Token:** login keeps the role name `finance_manager` instead of rewriting it to `dokter`.
- **Payroll staff list** leaves the finance manager out, as it did while the account was a doctor.
- **Titles** come from `user_access_policies.job_label` (already read at login and in Kelola Akses).

## Data change (one-off, on the server)

Migration `20261217_finance_manager_role.sql` adds the role and its menu rows. Then, by hand: Feby's `users.role_id`,
`users.role`, `user_roles`, and both job labels.

## Limits

- The finance manager can still open and edit medical records (any superadmin can). Only the acts listed above are closed.
- The Tanya Dokter page still shows the reply box; the server refuses the reply.
- A session opened before the switch keeps the doctor role until the next login.
- Order approval by the finance manager is a working procedure; the panel does not enforce it yet.
