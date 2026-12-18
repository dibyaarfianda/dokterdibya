# Staff Panel Menu Families Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One menu grouping for desktop, phone sidebar and "Lainnya", and eight page families that show as one sidebar menu with a tab bar over the existing pages.

**Architecture:** The sidebar HTML order and its 8 headers become the single grouping; a small shared table (`shell/menu-groups.js`) names and styles the groups. Families are built at load by `shell/menu-families.js`, which nests the existing member `<li>` nodes (ids unchanged) under a family `<li>` and draws a tab bar that clicks the member's existing nav link. Access, routes, show functions and red dots stay per page.

**Tech Stack:** Vanilla JS (classic deferred scripts + ES modules), AdminLTE 3 / Bootstrap 4, Jest (node `vm` tests locally, Puppeteer tests on the VPS).

**Spec:** `docs/superpowers/specs/2026-12-19-staff-menu-families-design.md`

## Global Constraints

- Nav ids, permission keys, routes, show functions and red-dot registry keys do not change (exception: `showKelolaJadwalPage` gets the right id, Task 3).
- Who may see a page does not change. Gajian stays visible to the doctor role only (`doctor-role-only d-none` on its own `<li>`).
- `index-adminlte.html`: committed size 313,173 bytes, strictest budget 315,000 (`FrontendModularizationStage2Wave4.test.js`). Only remove, reorder and add `<script>` tags there. Judge budget tests on LF content (`git show HEAD:… | wc -c`) or on the VPS.
- AdminLTE overrides need `!important`. New CSS goes in `staff/public/styles/staff-shell.css`.
- Text sizes in injected staff UI use px matching the mobile theme (title 14px, body 13px, meta 11px).
- Every release: bump every `vNNN` in `index-adminlte.html` and `STAFF_PWA_VERSION` in `staff/public/sw.js` to the next unused version; stage the snapshot on the VPS before the ff-merge (memory `staff_asset_release_staging`).
- Commit messages without a "Co-Authored-By" line (CLAUDE.md).
- Puppeteer suites cannot run on this PC; run them on the VPS (`PUPPETEER_EXECUTABLE_PATH` wrapper with `--no-sandbox`). Node `vm` suites run locally through the `node_modules` junction (memory `local_staff_ui_harness`).

## Review Focus

1. **Limited staff account** (account mode, a few nav ids granted): families must show only granted members, collapse to a plain menu with one, vanish with none. Tested in Task 7.
2. **Access change while logged in** (`staff:access-changed`, Kelola Akses edit): families, tab bar and group headers re-sync without reload. Tested in Task 7.
3. **Desktop resize across the breakpoint** (compact sidebar detach/attach): family nodes, shortcut proxies and Stok Opname survive both directions. Tested in Task 10.
4. **Stok Opname arriving late** (injected after login, re-inserted after sidebar rebuilds): becomes an Obat tab in table order, no duplicate. Tested in Task 7.
5. **Kelola Pasien clears every `.nav-link.active`** (`legacy/patient-tools.js`): tab bar must still mark the right tab. Tested in Task 8.

---

## Stage 1: Regroup and rename

### Task 1: Shared group table and regrouped sidebar HTML

**Files:**
- Create: `staff/public/scripts/shell/menu-groups.js`
- Modify: `staff/public/index-adminlte.html` (sidebar ~410-727, payroll launcher ~4215-4226, script tags ~3772)
- Modify: `staff/public/scripts/main.js` (`showDrugAuditPage`, remove the `nav-private` block ~2268-2272)
- Test: `staff/backend/tests/unit/StaffMenuStructure.test.js` (new, node)
- Test: update `DriverPayrollFeature.test.js`, `DrugAuditPageShell.test.js`, `Task10FinanceTeamAccess.test.js`, `StaffMenuNewBadges.test.js` (line ~77) wherever they assert `nav-private`

**Interfaces:**
- Produces: `window.staffMenuGroups = { GROUPS, groupKeyForHeader(text) }`, also `module.exports` (same shape). `GROUPS` exactly:

| key | label | header (HTML text) | icon |
|---|---|---|---|
| klinik | Klinik & Jadwal | KLINIK & JADWAL | fa-calendar-alt |
| pasien | Pasien | PASIEN | fa-users |
| percakapan | Percakapan | PERCAKAPAN | fa-comments |
| konten | Konten Portal | KONTEN PORTAL | fa-book-open |
| obat | Obat & Tarif | OBAT & TARIF | fa-capsules |
| keuangan | Keuangan | KEUANGAN | fa-wallet |
| tim | Tim | TIM | fa-user-friends |
| sistem | Monitoring & Sistem | MONITORING & SISTEM | fa-chart-line |

`groupKeyForHeader(text)` trims, compares case-insensitively, returns the key or `null`.

- [ ] **Step 1: Write the failing test `StaffMenuStructure.test.js`**

Parse the sidebar slice the way `StaffMenuBadges.test.js` does (`indexOf('nav-sidebar')` … `</nav>`), walking `<li class="nav-header">X</li>` and top-level `<li … id="…">` in order (decode `&amp;`). Tests:
- `sidebar headers are exactly the 8 groups in order`: headers equal `GROUPS.map(g => g.header)`.
- `every sidebar item sits under one group, Dashboard first`: the only item before the first header is `nav-dashboard`; every other id has a header that `groupKeyForHeader` maps.
- `items per group follow the spec`: assert the full id list per group:
  - klinik: `nav-klinik-private, nav-antrian-online, nav-docboard, nav-rsia-melinda, nav-rsud-gambiran, nav-rs-bhayangkara, nav-jadwal-booking, nav-booking-settings, nav-bulk-upload-usg`
  - pasien: `nav-kelola-pasien, nav-pasien-baru, nav-perhatian-khusus, management-nav-block-list`
  - percakapan: `nav-tanya-dokter, nav-support-chat, nav-community-chat, nav-patient-inbox, nav-pengumuman`
  - konten: `nav-artikel-kesehatan, nav-ruang-cerita, nav-birth-class, nav-voting, nav-birth-congrats, nav-birth-testimonials`
  - obat: `management-nav-kelola-obat, management-nav-kelola-supplier, nav-template-resep, nav-drug-audit, management-nav-kelola-tindakan, nav-estimasi-biaya`
  - keuangan: `nav-penjualan-obat, nav-prepay, nav-invoice-history, nav-finance-analysis, nav-staff-payroll`
  - tim: `nav-kantor-saya, nav-staff-briefing, management-nav-kelola-roles`
  - sistem: `nav-patient-activity, nav-staff-activity, nav-guest-activity, nav-patient-demo, nav-troubleshooting, nav-medify-sync`
- `dead and wrapper items are gone`: no `nav-record-history`, `nav-pengaturan`, `nav-import-fields`, `nav-private`, no `has-treeview` in the sidebar.
- `Gajian keeps the doctor-only restriction`: the `nav-staff-payroll` `<li>` class contains `doctor-role-only` and `d-none`.
- `renamed labels`: `nav-booking-settings` label `Pengaturan Booking`, `management-nav-block-list` label `Daftar Blokir`.
- `menu-groups loads before the sidebar scripts`: `scripts/shell/menu-groups.js?v=` appears before `mobile-quick-menu.js?v=` and `compact-sidebar.js?v=`.

- [ ] **Step 2: Run it to see it fail**

Run (in `staff/backend`, junction in place): `JWT_SECRET=test node node_modules/jest/bin/jest.js --coverage=false --runInBand --forceExit tests/unit/StaffMenuStructure.test.js`
Expected: FAIL (module missing, old headers).

- [ ] **Step 3: Create `menu-groups.js`** (classic IIFE like `page-registry.js`, exports to `window` and `module.exports`).

- [ ] **Step 4: Rewrite the sidebar block** to the order above. Move each `<li>` unchanged (same id, classes, link attributes, icon), except: remove the three dead items and the `nav-private` wrapper; Gajian `<li>` gets `class="nav-item doctor-role-only d-none"` and the normal `nav-icon fas fa-money-bill-wave` icon instead of `far fa-circle`; Audit Obat gets `nav-icon fas fa-clipboard-check`; relabel the two renames. Headers are `<li class="nav-header">KLINIK &amp; JADWAL</li>` etc. Add `<script defer src="scripts/shell/menu-groups.js?v=v598"></script>` before the `mobile-quick-menu.js` tag (the version is bumped in Task 5).

- [ ] **Step 5: Remove the `nav-private` handling** in `showDrugAuditPage` (`main.js`) and in the payroll launcher script in `index-adminlte.html`. Update the four listed tests that assert `nav-private` so they assert the new parentless items instead.

- [ ] **Step 6: Run the new test, the four updated tests, `StaffMenuBadges.test.js`, `AccessControlCatalogRegistry.test.js` and the `FrontendModularizationStage2*` budget tests**

Expected: PASS (budget tests judged on LF content: `git diff --stat` must show the HTML smaller).

- [ ] **Step 7: Commit** `feat(staff-menu): one grouping in the sidebar HTML, Private submenu and dead items removed`

### Task 2: Desktop compact sidebar uses the shared groups

**Files:**
- Modify: `staff/public/scripts/shell/compact-sidebar.js`
- Test: `staff/backend/tests/unit/StaffCompactSidebar.test.js` (Puppeteer, VPS)

**Interfaces:**
- Consumes: `window.staffMenuGroups.GROUPS`, `groupKeyForHeader` (Task 1).

- [ ] **Step 1: Update the tests first.** In `beforeEach`, add `await page.addScriptTag({ path: <menu-groups.js> })` before `compact-sidebar.js`. Replace the tests that pin the old layout:
  - `requested menus move to patient content and finance…` → `menus sit in the group of their sidebar header`: Estimasi Biaya in `obat`, Upload USG in `klinik`, Daftar Blokir in `pasien`, Aktivitas Staff in `sistem`, Briefing in `tim`, each link keeps its `data-staff-call`.
  - `schedule moves to System while Clinic group … stay hidden` → `clinic group is shown and searchable`: searching `RSIA Melinda` shows `nav-rsia-melinda` in group `klinik`, `#staff-compact-empty` stays hidden.
  - `search also finds the nested Gajian menu inside Private` → `search finds Gajian in Keuangan` for the doctor.
  - `production shell loads the feature with the current cache version`: also expect `menu-groups.js`.

- [ ] **Step 2: Run on the VPS and see the new tests fail.**

- [ ] **Step 3: Change `compact-sidebar.js`:** `GROUPS` comes from `window.staffMenuGroups.GROUPS` (label, icon, key); `groupFor(item, header)` = `groupKeyForHeader(header)`; delete `HEADER_GROUPS`, `CONTENT_IDS`, `FINANCE_IDS`, `SYSTEM_IDS`, `HIDDEN_GROUPS` and the hidden-group branch in `refresh()`. An item with no group (only Dashboard, always a shortcut) that is not a shortcut goes to the first group.

- [ ] **Step 4: Run the whole `StaffCompactSidebar.test.js` on the VPS.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(staff-menu): compact sidebar groups follow the sidebar headers`

### Task 3: Jadwal marks its own menu

**Files:**
- Modify: `staff/public/scripts/main.js` (`showKelolaJadwalPage` ~2049, resume map ~3308)
- Test: `staff/backend/tests/unit/StaffMenuStructure.test.js`

- [ ] **Step 1: Add test `every setTitleAndActive nav id exists in the sidebar or is a known non-sidebar page`**: collect the second argument of every `setTitleAndActive('…', 'id'` in `main.js`; each id is a sidebar id, or in an allowlist of ids that have no sidebar item (fill the allowlist from what the test reports, each with a reason comment; `nav-jadwal` must not be in it).
- [ ] **Step 2: Run, see it fail on `nav-jadwal`.**
- [ ] **Step 3:** `setTitleAndActive('Kelola Jadwal', 'nav-jadwal-booking', 'kelola-jadwal')`; add `'nav-jadwal-booking': () => showKelolaJadwalPage()` to the resume map, keep `'nav-jadwal'` there for old sessions.
- [ ] **Step 4: Run, PASS.**
- [ ] **Step 5: Commit** `fix(staff-menu): Jadwal page marks nav-jadwal-booking active`

### Task 4: "Lainnya" sheet grouped

**Files:**
- Modify: `staff/public/scripts/shell/mobile-quick-menu.js`, `staff/public/scripts/shell/actions.js` (sheet rendering ~88-130)
- Test: `staff/backend/tests/unit/StaffMobileQuickMenu.test.js` (node `vm`)

**Interfaces:**
- Produces: each `catalog()` entry gains `group` (group key or `null`); new `groupedMoreItems() -> [{ key, label, items }]` on `window.staffMobileQuickMenu`, in `GROUPS` order, groups without items left out, entries with `group: null` (Laboratorium, Profil) in a last section with `key: null, label: ''`. `moreItems()` keeps its flat shape (used by `menu-new-badges.js`).
- Group of an item: `closest('.staff-compact-group')?.dataset.group`, else the nearest preceding `.nav-header` sibling mapped by `groupKeyForHeader`.

- [ ] **Step 1: Write tests** (extend the `nav()` stub with a `group` key the loader exposes; give the vm context `window.staffMenuGroups` from `menu-groups.js`):
  - `groupedMoreItems follows the group order and skips quick-menu items`: items `nav-pengumuman`(percakapan), `nav-staff-payroll`(keuangan), `nav-kelola-pasien`(pasien, in quick selection) → sections `['percakapan','keuangan', null]`, `nav-kelola-pasien` absent, last section holds `laboratorium`/`profile` as allowed.
  - Update `catalog excludes structural tree groups…`: drop the `nav-private` fixture.
- [ ] **Step 2: Run, see them fail.**
- [ ] **Step 3: Implement** in `mobile-quick-menu.js`; in `actions.js` render a heading row (11px, uppercase, muted) before each section with a label; fallback list labels `Booking Setting` → `Pengaturan Booking`, `Obat/Alkes` → `Obat`.
- [ ] **Step 4: Run, PASS.**
- [ ] **Step 5: Commit** `feat(staff-menu): Lainnya sheet grouped like the sidebar`

### Task 5: Stage 1 release

- [ ] **Step 1:** Run the full unit suite on base (`origin/main`) and head on the VPS; compare failing lists (expect no new failures).
- [ ] **Step 2:** Bump to the next unused staff version (check `ls /var/www/dokterdibya-staff-releases` and `origin/main`); commit `chore(staff): vNNN menu regroup`.
- [ ] **Step 3:** Open the PR, merge, stage, verify, ff-merge (frontend only, no pm2 reload), post-verifier (memory `staff_asset_release_staging`).
- [ ] **Step 4: Live check** in the built-in browser (doctor, desktop and phone width): 8 groups in order on desktop, phone sidebar and "Lainnya"; RSIA Melinda visible on desktop; Gajian under Keuangan; Jadwal highlights its menu.

---

## Stage 2: Families and tab bar

### Task 6: Family table and pure rules

**Files:**
- Create: `staff/public/scripts/shell/menu-families.js` (classic IIFE; pure part exported through `module.exports`)
- Test: `staff/backend/tests/unit/StaffMenuFamilies.test.js` (node)

**Interfaces:**
- Produces: `FAMILIES = [{ key, label, icon, members: [{ id, tab }] }]`, exactly:

| key | label | icon | members (id: tab label) |
|---|---|---|---|
| rumah-sakit | Rumah Sakit | fa-hospital | nav-rsia-melinda: RSIA Melinda; nav-rsud-gambiran: RSUD Gambiran; nav-rs-bhayangkara: RS Bhayangkara |
| jadwal | Jadwal & Booking | fa-calendar-day | nav-jadwal-booking: Jadwal; nav-booking-settings: Pengaturan Booking |
| pasien | Pasien | fa-users | nav-kelola-pasien: Kelola Pasien; nav-pasien-baru: Pasien Baru; nav-perhatian-khusus: Perhatian Khusus |
| percakapan | Percakapan | fa-comments | nav-tanya-dokter: Tanya Dokter; nav-support-chat: Chat Bantuan; nav-community-chat: Chat Komunitas; nav-patient-inbox: Inbox Pasien |
| konten | Konten Portal | fa-newspaper | nav-artikel-kesehatan: Artikel; nav-ruang-cerita: Ruang Cerita; nav-birth-class: Kelas Dr. Dibya; nav-voting: Voting |
| kelahiran | Kelahiran | fa-baby | nav-birth-congrats: Ucapan Kelahiran; nav-birth-testimonials: Testimoni |
| obat | Obat | fa-capsules | management-nav-kelola-obat: Daftar Obat; management-nav-kelola-supplier: Supplier; nav-stock-opname: Stok Opname; nav-template-resep: Template Resep |
| aktivitas | Aktivitas | fa-user-check | nav-patient-activity: Pasien; nav-staff-activity: Staff; nav-guest-activity: Demo; nav-patient-demo: Portal Pasien Dummy |

- Pure functions: `familyOf(navId) -> family|null`; `visibleMembers(family, isVisible: id => boolean) -> member[]` (table order); `pickTab(family, visibleIds: string[], lastId: string|null) -> string|null` (lastId if visible, else first visible, else null); `familyMode(visibleCount) -> 'hidden'|'single'|'tabs'` (0, 1, ≥2).

- [ ] **Step 1: Tests:** every member id appears in exactly one family; every member id except `nav-stock-opname` is a sidebar id (read the HTML as in Task 1); no family member is outside its spec group (`rumah-sakit`, `jadwal` in klinik; `pasien` in pasien; `percakapan` in percakapan; `konten`, `kelahiran` in konten; `obat` in obat; `aktivitas` in sistem); `pickTab` returns lastId when visible, first visible when lastId is hidden or null, null for none; `familyMode(0|1|3)`.
- [ ] **Step 2: Run, FAIL.**  **Step 3: Implement.**  **Step 4: Run, PASS.**
- [ ] **Step 5: Commit** `feat(staff-menu): family table and rules`

### Task 7: Family items in the sidebar

**Files:**
- Modify: `staff/public/scripts/shell/menu-families.js` (DOM part), `staff/public/index-adminlte.html` (script tag after `menu-groups.js`), `staff/public/styles/staff-shell.css`
- Test: `staff/backend/tests/unit/StaffMenuFamiliesDom.test.js` (Puppeteer, VPS; load the real sidebar slice like `StaffCompactSidebar.test.js`)

**Interfaces:**
- Produces: `window.staffMenuFamilies = { FAMILIES, familyOf, visibleMemberIds(key) -> string[], open(key), sync() }`; event `staff:menu-families-changed` on `window` after every sync that changed something.
- DOM: `li.nav-item.staff-menu-family[data-family=<key>]` (no id) at the position of its first member, holding `a.nav-link.staff-menu-family-link` (`<i class="nav-icon fas …">`, `<p>label</p>`, `<span class="staff-new-dot" data-menu-dot="family:<key>" hidden>`) and `ul.nav.nav-treeview.staff-menu-family-members` with the member `<li>`s in table order.
- Last tab: `localStorage` key `staff_menu_family_tab_v1:<staff id>`, JSON `{ <familyKey>: <navId> }`, written when a member link becomes `.active`; storage errors ignored.

Rules: the wrap runs synchronously when the deferred script executes (before `compact-sidebar.js` captures its nodes). A member visible = not `hidden`, no `d-none`, `style.display !== 'none'`. `familyMode` hidden → family `hidden`; single → family label and icon become the member's, click opens it; tabs → click opens `pickTab`. The family link click calls `preventDefault()` and `stopPropagation()` (keeps AdminLTE's treeview handler away) and then `.click()` on the chosen member's `.nav-link`. Re-sync (debounced 50 ms) on: member attribute changes (`class`, `style`, `hidden`; compare a visibility signature so `staff-compact-filtered` toggles do not loop), member list `childList` (a late `nav-stock-opname` is moved into the Obat list in table order), `staff:access-changed`. After a changed sync call `window.staffCompactSidebar?.refresh()` and `syncSidebarHeaders` equivalent (`window.staffAccountAccess?.syncSidebarHeaders?.()`; export it from `account-access.js` if missing). CSS: `.staff-menu-family:not(.menu-open) > .staff-menu-family-members { display: none !important; }`.

- [ ] **Step 1: Tests** (doctor fixture and a limited-staff fixture with only `nav-kelola-pasien`, `nav-pasien-baru` visible):
  - `members keep their ids and are nested under their family`.
  - `limited staff: one visible member collapses to that page` (staff granted only `nav-perhatian-khusus` sees "Perhatian Khusus", click opens it) and `no visible member hides the family and empty headers`.
  - `access change re-syncs` (unhide `nav-support-chat` after load → Percakapan switches from single to tabs).
  - `family click opens the last used tab, else the first` (with a stubbed `localStorage`).
  - `late Stok Opname becomes the third Obat member` (insert `#nav-stock-opname` after `#management-nav-kelola-obat` after load).
  - `family click does not toggle the treeview` (member list stays hidden after clicking the family link).
- [ ] **Step 2: Run on the VPS, FAIL.**  **Step 3: Implement.**  **Step 4: Run, PASS.**
- [ ] **Step 5: Commit** `feat(staff-menu): family items in the sidebar`

### Task 8: Tab bar

**Files:**
- Modify: `staff/public/scripts/shell/menu-families.js`, `staff/public/styles/staff-shell.css`
- Test: `staff/backend/tests/unit/StaffMenuFamiliesDom.test.js`

**Interfaces:**
- Produces: `nav#staff-family-tabs.staff-family-tabs[role=tablist]`, created once, first child of `.content-wrapper`; buttons `button.staff-family-tab[role=tab][data-nav-target=<id>][aria-selected]` with the tab label and `<span class="staff-new-dot" data-menu-dot="<id>" hidden>`; CSS variable `--staff-family-tabs-height` on `document.documentElement` (`0px` when hidden).

Rules: shown when the current page's member belongs to a family in mode `tabs`; current = the member whose `.nav-link` is `.active`, else the last member that was active (remember it on `page:changed`, because `showManagePatientsPage` strips every `.nav-link.active`), cleared when `page:changed` names a page outside the family. Re-render on `page:changed`, member link class changes, and `staff:menu-families-changed`. Clicking a non-selected tab clicks the member's `.nav-link`. Classes are `staff-family-tab*`, never `.nav-link`. Horizontal scroll, 13px text, selected tab underlined in the theme green. Full-height pages that size themselves to the viewport subtract `var(--staff-family-tabs-height)` (check Chat Komunitas under `body.community-chat-active` and the hospital pages in Task 13).

- [ ] **Step 1: Tests:** `tab bar lists visible members in table order and selects the open one`; `clicking a tab clicks the member link` (spy on `data-staff-call` handler); `tab bar hides on a page outside any family and on a single-member family`; `selected tab survives a page that clears every .nav-link.active` (open Kelola Pasien, then remove `active` from all `.nav-link`, re-render → Kelola Pasien still selected); `height variable is 0px when hidden`.
- [ ] **Step 2: FAIL.**  **Step 3: Implement.**  **Step 4: PASS.**
- [ ] **Step 5: Commit** `feat(staff-menu): tab bar over family pages`

### Task 9: Red dots for families and tabs

**Files:**
- Modify: `staff/public/scripts/shell/menu-new-badges.js` (`apply()` mirror loop, `hiddenKeys`)
- Test: `staff/backend/tests/unit/StaffMenuNewBadges.test.js` (Puppeteer)

**Interfaces:**
- Consumes: `staffMenuFamilies.visibleMemberIds(key)` (Task 7); `moreItems()` entries may carry `navIds: string[]` (Task 11).

Rules: a mirror with `data-menu-dot="family:<key>"` is shown when any of `visibleMemberIds(key)` has a dot; `hiddenKeys` = `moreItems().flatMap(e => e.navIds || [e.navId])`. Tab buttons are plain mirrors (already handled). Call `apply()` on `staff:menu-families-changed`.

- [ ] **Step 1: Tests:** `family dot follows any visible member` (badges `{ 'nav-support-chat': true }` → family `percakapan` dot shown, tab dot shown); `opening the tab clears tab and family dot`; `a hidden member's dot never lights its family`.
- [ ] **Step 2: FAIL.**  **Step 3: Implement.**  **Step 4: PASS.**
- [ ] **Step 5: Commit** `feat(staff-menu): red dots on families and tabs`

### Task 10: Desktop shortcuts for nested members

**Files:**
- Modify: `staff/public/scripts/shell/compact-sidebar.js` (`attach()`, `refresh()`, `detach()`)
- Test: `staff/backend/tests/unit/StaffCompactSidebar.test.js` (load `menu-groups.js` and `menu-families.js` first)

Rules: a `SHORTCUTS` id whose node is nested in a family gets a proxy in `#staff-compact-shortcuts`: `li.nav-item.staff-compact-shortcut-proxy[data-shortcut-for=<id>]` (no id) with a copy of the member link's icon and label, its own rail badge, and `<span class="staff-new-dot" data-menu-dot="<id>" hidden>`; click → member `.nav-link.click()`. In `refresh()`: `proxy.hidden = !isAllowed(member)`, proxy link `active` mirrors the member link. The member stays inside its family. `detach()` removes proxies; `originalNodes` already contain the family `<li>`s.

- [ ] **Step 1: Tests:** `doctor keeps Tanya Dokter as a shortcut and as a Percakapan tab`; `staff keeps Pasien Baru as a shortcut`; `shortcut proxy follows access and active state`; `resize to phone and back keeps families, proxies and Stok Opname` (Review Focus 3).
- [ ] **Step 2: FAIL.**  **Step 3: Implement.**  **Step 4: PASS.**
- [ ] **Step 5: Commit** `feat(staff-menu): shortcuts to pages inside a family`

### Task 11: "Lainnya" shows families as one entry

**Files:**
- Modify: `staff/public/scripts/shell/mobile-quick-menu.js`
- Test: `staff/backend/tests/unit/StaffMobileQuickMenu.test.js`

Rules: in `moreItems()`/`groupedMoreItems()`, members of a family in mode `tabs` become one entry `{ key: 'family:<key>', text: family label, iconClass: 'fas <icon>', icon, navIds: visibleMemberIds, group, run: () => staffMenuFamilies.open(key) }`, counted with every visible member even if one is in the Quick Menu; a family in mode `single` stays the member's own entry (left out when it is in the Quick Menu). `catalog()` and the Quick Menu editor keep single pages.

- [ ] **Step 1: Tests:** `two visible Percakapan members give one Percakapan entry with both navIds`; `a quick-menu member still leaves its family entry`; `a single-member family stays a page entry`; `editor catalog still lists single pages`.
- [ ] **Step 2: FAIL.**  **Step 3: Implement.**  **Step 4: PASS.**
- [ ] **Step 5: Commit** `feat(staff-menu): families in the Lainnya sheet`

### Task 12: Kelola Akses locations

**Files:**
- Modify: `staff/backend/config/accessControlCatalog.js` (`MODULE_INFO` locations)
- Test: `staff/backend/tests/unit/StaffMenuStructure.test.js`

Write locations as `Group → Family → Tab`, dropping a family whose name equals its group (Percakapan, Konten Portal, Pasien). Exact strings:

access `Tim → Kelola Akses`; analytics `Keuangan → Analisa Keuangan (grafik pendapatan, kunjungan, obat)`; announcements `Percakapan → Pengumuman`; appointments `Klinik & Jadwal → Jadwal & Booking → Jadwal; riwayat janji di Klinik Privat`; articles `Konten Portal → Artikel`; billing `Klinik Privat → Tagihan; Keuangan → Invoice / Keuangan, Pembayaran di Muka`; birth_classes `Konten Portal → Kelas Dr. Dibya`; booking `Klinik & Jadwal → Jadwal & Booking → Pengaturan Booking`; checkup_prepay `Keuangan → Pembayaran di Muka → Paket`; community_chat `Percakapan → Chat Komunitas, Inbox Pasien`; cost_estimates `Obat & Tarif → Estimasi Biaya`; dashboard `Dashboard`; docboard `Klinik & Jadwal → DocBoard`; drug_audit `Obat & Tarif → Audit Obat`; stock_opname `Obat & Tarif → Obat → Stok Opname`; finance_analysis `Keuangan → Analisa Keuangan`; greeting_cards `Konten Portal → Kelahiran → Ucapan Kelahiran`; hospital_appointments `Klinik & Jadwal → Rumah Sakit (RSIA Melinda, RSUD Gambiran, RS Bhayangkara)`; integrations `Monitoring & Sistem → MEDIFY Sync`; inventory `Obat & Tarif → Obat → Daftar Obat (penyesuaian stok, pesanan); data Analisa Keuangan`; logs `Monitoring & Sistem → Aktivitas → Staff, Demo`; medical_import `Tombol Import di Klinik Privat`; medical_records `Klinik Privat, halaman RS, Pasien → Kelola Pasien`; medications `Obat & Tarif → Obat → Template Resep; Keuangan → Penjualan Obat; Klinik Privat → Resep`; obat_alkes `Obat & Tarif → Obat → Daftar Obat`; obat_logs `Obat & Tarif → Obat → Daftar Obat (riwayat keluar-masuk stok)`; online_queue `Klinik & Jadwal → Antrian Online; antrian di Klinik Privat`; patient_access `Pasien → Daftar Blokir, Perhatian Khusus`; patient_activity `Monitoring & Sistem → Aktivitas → Pasien`; patient_demo `Monitoring & Sistem → Aktivitas → Portal Pasien Dummy`; patient_feedback `Monitoring & Sistem → Troubleshooting (masukan pasien)`; patient_questions `Percakapan → Tanya Dokter`; patient_stories `Konten Portal → Ruang Cerita; Konten Portal → Kelahiran → Testimoni`; patients `Pasien → Kelola Pasien, Pasien Baru`; polls `Konten Portal → Voting`; practice_schedules `Klinik & Jadwal → Jadwal & Booking → Jadwal`; roles `Tim → Kelola Akses (khusus dokter)`; services `Obat & Tarif → Tarif; pilihan tarif di tagihan`; settings `Obat & Tarif → Tarif`; staff_briefing `Tim → Briefing`; staff_payroll `Keuangan → Gajian`; staff_workdesk `Tim → Kantor Saya`; stock `Obat & Tarif → Obat → Daftar Obat (ubah jumlah stok)`; sunday_clinic `Klinik & Jadwal → Klinik Privat`; suppliers `Obat & Tarif → Obat → Supplier`; support_chat `Percakapan → Chat Bantuan`; system `Monitoring & Sistem → Troubleshooting`; tanya_finance `Percakapan → Tanya Dokter (statistik dan langganan)`; users `Tim → Kelola Akses (khusus dokter)`; usg_exam `Klinik Privat dan halaman RS → bagian USG; Klinik & Jadwal → Upload USG`. Others unchanged.

- [ ] **Step 1: Test `no Kelola Akses location names an old menu`**: no location contains `Operasional`, `Komunikasi`, `Beranda →`, `Sistem →` (as a first segment), `Private`, `Booking Settings`, `Block List`, `Import Fields`, `Pengaturan;`.
- [ ] **Step 2: FAIL.**  **Step 3: Replace the strings.**  **Step 4: PASS, plus the `AccessControl*` suites.**
- [ ] **Step 5: Commit** `feat(staff-menu): Kelola Akses names the new menu places`

### Task 13: Stage 2 release and browser check

- [ ] **Step 1:** Full unit suite base vs head on the VPS (compare failing lists); Puppeteer suites of Tasks 2, 7-10 pass.
- [ ] **Step 2:** Bump to the next unused staff version, commit, PR, merge, stage, verify, ff-merge, post-verifier.
- [ ] **Step 3: Live check in the built-in browser**, doctor account, desktop (1440 px) and phone width (375 px): every family opens its last tab; every tab opens its page; Chat Komunitas input and the three hospital pages are not covered by the tab bar (fix with `--staff-family-tabs-height` if they are, then re-release); a dot shows on a tab and its family and clears when opened; the desktop search "Tanya" opens Tanya Dokter; Stok Opname appears in Obat. Then the same with a limited staff account (ask the user which account to use, never type a password).
- [ ] **Step 4:** Add a CLAUDE.md section "Staff Menu Groups and Families" (where groups and families are defined, the rule for adding a new menu: put its `<li>` under the right header, add it to a family only when it belongs to one, add its activity source). Commit and push.
