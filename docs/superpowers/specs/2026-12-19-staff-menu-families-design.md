# Staff Panel Menu: One Grouping, Page Families with Tabs

Date: 19 December 2026. Status: design, waiting for the user's approval.

## Intent

The staff panel has about 46 sidebar menus for the doctor account. Staff must guess where a menu is, and a new menu has no clear place. The user asked for menus and submenus that are tidy, and chose to also combine related pages.

Why it is untidy today:

1. Three different arrangements of the same menus:
   - the HTML order with 7 headers (BERANDA, KLINIK, PASIEN, KOMUNIKASI, OPERASIONAL, MONITORING, SISTEM), used by the phone sidebar;
   - the desktop compact sidebar with 8 other groups, built from the HTML headers plus three exception lists (`CONTENT_IDS`, `FINANCE_IDS`, `SYSTEM_IDS` in `staff/public/scripts/shell/compact-sidebar.js`);
   - the phone "Lainnya" sheet, one flat list without groups (`moreItems()` in `shell/mobile-quick-menu.js`, drawn in `shell/actions.js`).
2. On desktop, group names do not match their content (Estimasi Biaya, Upload USG and Block List under "Konten Pasien"; Aktivitas Staff and Briefing under "Keuangan & Tim"; Jadwal under "Sistem"; Audit Obat inside a submenu named "Private", far from Obat and Stok Opname).
3. The only real submenu is "Private" (Gajian, Audit Obat); the name says nothing.
4. Mixed naming (Booking Settings, Block List next to Indonesian names).
5. On desktop the group `klinik` is hidden on purpose (`HIDDEN_GROUPS`, tested in `StaffCompactSidebar.test.js`), so RSIA Melinda, RSUD Gambiran, RS Bhayangkara and, for the doctor, Kantor Saya are in neither the desktop sidebar nor its search.
6. Three sidebar items are permanently hidden with `display: none !important`: `nav-record-history`, `nav-pengaturan`, `nav-import-fields`.

## Goals

- One grouping, defined once, used by the desktop sidebar, the phone sidebar and the phone "Lainnya" sheet.
- Related pages become one sidebar menu (a "family") with a tab bar above the page.
- Doctor sidebar goes from about 46 items to about 27, in 8 groups.

## Non-goals

- No page content is rewritten. Each page keeps its container, module, API and show function.
- No change to who may see what. Kelola Akses stays per page.
- No change to nav ids, permission keys, routes, or the red-dot registry keys. `nav-private` stays in the backend navigation registry (`accessControlRegistry.js`) as an id without a sidebar item.
- Shortcuts (PINTASAN) on desktop and the phone Quick Menu keep working as today.

## Anti-goals

- A staff member loses a page they can open today, or sees one they could not.
- A red dot stops appearing, or never clears.
- A reload or a push-notification link opens the wrong page.
- New markup in `index-adminlte.html` (it has byte budgets in the `FrontendModularizationStage2*` tests; the committed file is 313,173 bytes and the strictest budget is 315,000, so about 1.8 KB is left; only remove or reorder there. On a Windows checkout with CRLF the budget tests fail whatever is changed, so judge them on LF content or on the VPS).

## Approaches

- **A. Family menu + tab bar over the existing pages (chosen by the user, 19 Dec 2026).** One sidebar item per family; a tab bar drawn by the shell; each tab opens the existing page through its existing nav link. Access, dots, routes stay per page. Cheap and reversible. Trade-off: switching tabs is a page switch (data loads again, as today), and pages with full-screen layouts need a check.
- **B. Truly merge pages.** One container and module per family. Cleanest result, but dozens of modules and tests change, per-tab access must be rebuilt, each family can break. Rejected: little extra benefit for staff.
- **C. Nested submenus in the sidebar only.** Rejected: the user asked for pages to be combined.

## Design

### Groups (same on desktop, phone sidebar, "Lainnya")

Order and content. **Bold** = family. Dashboard stays first, outside the groups.

| Group | Items |
|---|---|
| Klinik & Jadwal | Klinik Privat, Antrian Online, DocBoard, **Rumah Sakit**, **Jadwal & Booking**, Upload USG |
| Pasien | **Pasien**, Daftar Blokir |
| Percakapan | **Percakapan**, Pengumuman |
| Konten Portal | **Konten Portal**, **Kelahiran** |
| Obat & Tarif | **Obat**, Audit Obat, Tarif, Estimasi Biaya |
| Keuangan | Penjualan Obat, Pembayaran di Muka, Invoice / Keuangan, Analisa Keuangan, Gajian |
| Tim | Kantor Saya, Briefing, Kelola Akses |
| Monitoring & Sistem | **Aktivitas**, Troubleshooting, MEDIFY Sync |

A group with no visible item is not shown (as today).

The desktop `klinik` group is no longer hidden. Desktop shortcuts stay (`SHORTCUTS` in `compact-sidebar.js`); an item shown as a shortcut is not repeated in its group, as today. This is my call: the user saw the group in the proposal and did not object, but did not explicitly confirm un-hiding it.

### Families and their tabs

| Family | Tabs (existing nav id) |
|---|---|
| Rumah Sakit | RSIA Melinda (`nav-rsia-melinda`), RSUD Gambiran (`nav-rsud-gambiran`), RS Bhayangkara (`nav-rs-bhayangkara`) |
| Jadwal & Booking | Jadwal (`nav-jadwal-booking`), Pengaturan Booking (`nav-booking-settings`) |
| Pasien | Kelola Pasien (`nav-kelola-pasien`), Pasien Baru (`nav-pasien-baru`), Perhatian Khusus (`nav-perhatian-khusus`) |
| Percakapan | Tanya Dokter (`nav-tanya-dokter`), Chat Bantuan (`nav-support-chat`), Chat Komunitas (`nav-community-chat`), Inbox Pasien (`nav-patient-inbox`) |
| Konten Portal | Artikel (`nav-artikel-kesehatan`), Ruang Cerita (`nav-ruang-cerita`), Kelas Dr. Dibya (`nav-birth-class`), Voting (`nav-voting`) |
| Kelahiran | Ucapan Kelahiran (`nav-birth-congrats`), Testimoni (`nav-birth-testimonials`) |
| Obat | Daftar Obat (`management-nav-kelola-obat`), Supplier (`management-nav-kelola-supplier`), Stok Opname (`nav-stock-opname`), Template Resep (`nav-template-resep`) |
| Aktivitas | Pasien (`nav-patient-activity`), Staff (`nav-staff-activity`), Demo (`nav-guest-activity`), Portal Pasien Dummy (`nav-patient-demo`) |

Family rules:

- A tab exists only when the staff member may see that page (the same visibility the sidebar item has today: account navigation, `dokter-only`, `doctor-role-only`, `hidden`).
- A family with one visible tab shows as that page's own menu name and has no tab bar. A family with no visible tab is not shown.
- Clicking the family opens the tab used last in that family on this device (per staff, localStorage), else the first visible tab.
- The tab bar is a shell bar at the top of the content area, above the page container, created by JS (the shell page title is permanently hidden, and no markup is added to `index-adminlte.html`). Same place on desktop and phone; it scrolls sideways when it does not fit. It uses its own classes, not Bootstrap `.nav-link`: `showManagePatientsPage` removes `active` from every `.nav-link` in the document (`legacy/patient-tools.js`). Text sizes in px matching the staff theme (CLAUDE.md section 83).
- A tab switch calls the member's existing nav link (`.click()`), so the show function, route (`lastStaffNavId`), "seen" marking and `page:changed` behave as today. The current tab is the member whose nav link is active.
- A show function that activates a nav id that does not exist is corrected, because tabs, family state and dot clearing depend on the active link. Known case: `showKelolaJadwalPage` passes `nav-jadwal`; the item is `nav-jadwal-booking` (`main.js`). Check every member's show function for the same fault.
- Tabs come from the family table, not from where the node sits. A member that is also a desktop shortcut (`nav-tanya-dokter` for the doctor, `nav-pasien-baru` for staff) or a phone Quick Menu button stays a tab; the shortcut is an extra direct link to that tab and must not be lost when members are nested. The family is active when the page was opened from a shortcut. The one-tab rule and the "Lainnya" family entry count every visible member, shortcut or not.
- Red dot: on a tab when that page has one; on the family when any visible tab has one; group and rail dots as today. Opening a tab clears only that tab's dot.
- Active state: the family is active when one of its pages is open.
- Desktop search finds tab names ("Tanya Dokter") and opens that tab directly.
- Stok Opname's item is injected later by `shell/stock-opname-nav.js` and re-inserted after sidebar rebuilds; it must end up as a tab of Obat, and appear in the tab bar when it arrives.

Suggested structure (builder may choose another that meets the rules): one new module, for example `shell/menu-families.js`, holding the family table; each family is a new `<li>` without an id whose hidden nested list contains the original member `<li>` nodes. The compact sidebar already counts dots, active links and search matches of nested items, and `applyAccountAccess` keeps toggling the members by id. Warning: `menu-new-badges.js` only handles `li.nav-item[id]` (dot injection and parent roll-up), so a family without an id gets no dot on the phone sidebar unless that module learns about families; and a family WITH an id is hidden by `applyAccountAccess` because the id is not in `navigation`.

### Renames (labels only)

- "Booking Settings" → "Pengaturan Booking"
- "Block List" → "Daftar Blokir"
- "Obat" (sidebar) → "Daftar Obat" as a tab; the family is "Obat"
- Submenu "Private" removed; Gajian goes to Keuangan, Audit Obat to Obat & Tarif. Gajian is visible today only because its parent carries `doctor-role-only d-none`; the Gajian item gets that restriction itself, so nobody new sees it.

Kelola Akses shows where each permission lives through `location` strings built from the old headers (for example "Sistem → Booking Settings", "Operasional → Private → Audit Obat" in `staff/backend/config/accessControlCatalog.js`). The whole table is rewritten to the new group, family and label. The fallback "Lainnya" list in `shell/actions.js` gets the same labels. Other names stay.

### Removed

The three permanently hidden sidebar items (`nav-record-history`, `nav-pengaturan`, `nav-import-fields`) are removed from the sidebar only; pages and functions stay. `nav-invoice-history` is NOT removed: it is hidden by `d-none` only and account navigation can show it.

### Phone

- Sidebar: same groups as headers, same families.
- "Lainnya": items under group headings, families as one entry, in the same order. Items already in the Quick Menu stay left out, as today.
- "Atur Quick Menu": still lists single pages (a quick button is a direct shortcut to one page, for example Tanya Dokter). Saved selections keep working because nav ids do not change.
- The `more` dot keeps its rule (lit when a menu not in the Quick Menu has a dot).
- "Laboratorium" and "Profil" (added by the Quick Menu catalog without a sidebar item) come last in "Lainnya", without a heading.

### Single definition

The group of an item comes from one place. Preferred: the HTML order and headers are rewritten to the 8 groups, the compact sidebar maps header to group one to one, and the three exception lists are deleted. The family table is the second and last definition.

## Stages

1. **Regroup and rename**: new groups in all three views, renames, "Private" and dead items removed, `klinik` group shown. Deployable alone.
2. **Families and tab bar.** Deployable alone on top of stage 1.

## Constraints

- Staff version bump on every release: every `vNNN` reference in `index-adminlte.html` and `STAFF_PWA_VERSION` in `sw.js`; stage the staff release on the VPS before the merge.
- AdminLTE overrides need `!important` (CLAUDE.md section 7); new CSS goes in `staff-shell.css`, not inline in the HTML.
- Functions used by markup are reached through the existing `data-staff-call` / `data-shell-action` attributes.

## Tests

Also touched by removing "Private": `DriverPayrollFeature.test.js`, `DrugAuditPageShell.test.js`, `Task10FinanceTeamAccess.test.js`, `StaffMenuNewBadges.test.js`, and the references in `main.js` and `index-adminlte.html`.

Update: `StaffCompactSidebar.test.js` (it asserts the hidden clinic group and Jadwal in `sistem`), `StaffMobileQuickMenu.test.js`, `MobileNavigationActiveState.test.js`, `StaffMenuBadges.test.js`, the `AccessControl*` tests if labels are asserted, and the byte-budget tests. Guided tours (`shell/guided-tour.js`) that point at a sidebar item must still find it.

New unit tests: every sidebar nav id belongs to exactly one group; every family member id exists; family visibility, single-tab collapse, dot roll-up, last-used tab.

Browser check before calling a stage done (doctor account and one limited staff account, desktop and phone width): every menu opens its page; each tab opens; a dot shows on tab and family and clears; clicking a family returns to the tab used last (a reload opens the Dashboard, as today); Chat Komunitas (body class `community-chat-active`) and the three hospital tabs lay out correctly under the tab bar; Stok Opname appears for a staff account holding `stock_opname.count`.

## Left to the builder

- Markup and CSS of the tab bar.
- How the family item is built and kept in sync when the compact sidebar attaches and detaches on resize.
- Icons of the new groups and families.
- Whether stage 1 reorders the HTML or keeps a mapping table, as long as there is one definition.
