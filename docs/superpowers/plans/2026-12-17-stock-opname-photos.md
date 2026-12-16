# Stok Opname Photos Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Every stock opname count carries 1–3 shelf photos, compressed by the server, shown to the doctor, deleted after 6 months.

**Architecture:** New table `stock_opname_item_photos`; new service `StockOpnamePhotoService` (compress with `sharp`, store through `services/r2Storage.js`); photo routes beside the existing count routes; `saveItemCount` refuses a count without a photo.

**Tech Stack:** Node/Express, mysql2 (MariaDB), multer (memory storage), sharp 0.34, jest with `tests/helpers/fakeConnection.js`; staff panel ES modules.

**Spec:** `docs/superpowers/specs/2026-12-17-stock-opname-photos-design.md`

## Global Constraints

- Blind count (CLAUDE.md sections 77, 79): staff responses gain only `photos: [{ id, uploaded_at }]` per item. Nothing else new.
- The original upload is never written to disk, R2 or the database, and never logged.
- Stored image: WebP, long side at most 1280 px, quality 70, EXIF orientation applied, no metadata. Never enlarged.
- Upload limit 15 MB; accepted types image/jpeg, image/png, image/webp.
- R2 folder `stock-opname-photos/`; key `stock-opname-photos/<sessionId>/<itemId>-<random 16 hex>.webp`. Files are served only by a logged-in route that checks the caller and the folder with `isKeyInFolders` (CLAUDE.md section 70). Never add the folder to any public list.
- Staff pages show protected images through `staff/public/scripts/protected-media.js` (never a bare `src`).
- Exact texts: "Foto rak", "Foto rak wajib sebelum menyimpan hitungan.", "Foto tidak dapat dibaca. Ambil ulang fotonya.", "Ukuran foto maksimal 15 MB.", "Maksimal 3 foto per obat.", "Minimal satu foto untuk hitungan ini.", "Sesi sudah dikirim", "Penyimpanan foto sedang bermasalah. Coba lagi.", "Coba lagi".
- Retention 6 months. Lock order: session row → item row → photo rows. No R2 call while holding a row lock longer than needed: compress and upload BEFORE the transaction, then insert; on insert failure delete the uploaded object.
- Dates shown go through `window.DibyaDateTime`. Commits without any Co-Authored-By line.
- Tests from `staff/backend`: `JWT_SECRET=test node node_modules/jest/bin/jest.js --coverage=false --runInBand --forceExit <files>`.

## Review Focus

- A file that is not an image, a 0-byte file, a huge-dimension image (decompression bomb: keep sharp's default pixel limit), a 16 MB file.
- Fourth photo for an item; deleting the only photo of a counted item; upload/delete after the session was sent; staff uploading to a doctor-only or scheduled session (404, same as the count routes).
- A staff member opening a photo of a doctor-only session by guessing its id (404).
- Insert fails after the R2 upload (object removed); R2 upload fails (nothing inserted, 503 text).
- Retention job: R2 delete fails for one photo (row kept, others continue).

---

### Task 1: Storage, compression, rules (backend)

**Files:** Create `staff/backend/migrations/20261217_stock_opname_photos.sql`, `staff/backend/services/StockOpnamePhotoService.js`; Modify `staff/backend/services/StockOpnameCountService.js`, `staff/backend/constants/stockOpname.js`; Tests `tests/unit/StockOpnamePhotoService.test.js`, extend `StockOpnameMigration.test.js`, `StockOpnameCount.test.js`.

**Migration (idempotent, additive):**
```sql
CREATE TABLE IF NOT EXISTS stock_opname_item_photos (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  item_id INT UNSIGNED NOT NULL,
  session_id INT UNSIGNED NOT NULL,
  r2_key VARCHAR(255) NOT NULL,
  bytes INT UNSIGNED NOT NULL,
  width SMALLINT UNSIGNED NOT NULL,
  height SMALLINT UNSIGNED NOT NULL,
  uploaded_by VARCHAR(100) NOT NULL,
  uploaded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_soip_item (item_id),
  INDEX idx_soip_uploaded (uploaded_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

**Interfaces (Produces):**
- Constants: `PHOTO_MAX_BYTES = 15 * 1024 * 1024`, `PHOTO_MAX_PER_ITEM = 3`, `PHOTO_LONG_SIDE = 1280`, `PHOTO_QUALITY = 70`, `PHOTO_RETENTION_MONTHS = 6`, `PHOTO_FOLDER = 'stock-opname-photos'`.
- `compressPhoto(buffer)` → `{ buffer, width, height, bytes }` (throws 400 "Foto tidak dapat dibaca. Ambil ulang fotonya." on any decode error or empty buffer).
- `addPhoto({ sessionId, itemId, buffer, actor, doctor })` → `{ id, uploaded_at }`. Session must be open and visible to the caller (reuse the count service's visibility rule; export what is needed rather than copying it); item must belong to the session; at most 3.
- `removePhoto({ sessionId, itemId, photoId, actor, doctor })` → `{ success: true }`; refused when it is the last photo and the item has `counted_qty IS NOT NULL` (400 "Minimal satu foto untuk hitungan ini.").
- `getPhotoFile({ photoId, doctor })` → `{ buffer, contentType: 'image/webp' }`; 404 for a photo whose session the caller may not see (staff: doctor_only or scheduled sessions).
- `listPhotosByItems(itemIds, queryable = db)` → Map itemId → `[{ id, uploaded_at }]`.
- `purgeExpiredPhotos(now = new Date())` → `{ deleted, failed }`.
- `saveItemCount`: after locking the item, 400 "Foto rak wajib sebelum menyimpan hitungan." when the item has no photo row. `getSessionForCounter` items gain `photos`.
- Storage is injected for tests (`setStorage(fake)` or a parameter); default `services/r2Storage.js` (`uploadBuffer(key, buffer, 'image/webp')`, `getFileBuffer(key)`, `deleteFile(key)` — read their real signatures first).

- [ ] Tests first (real sharp on a generated image: a 4000x3000 JPEG with EXIF orientation and a GPS tag becomes WebP ≤ 1280, no EXIF; a 300x200 image is not enlarged; text bytes are refused), each rule above, the failure paths in Review Focus. See them fail, implement, pass.
- [ ] Commit `feat(stock-opname): shelf photos are compressed by the server and required for a count`.

### Task 2: Routes, doctor data, retention job

**Files:** Modify `staff/backend/routes/stock-opname.js`, `staff/backend/routes/drug-audit.js`, `staff/backend/services/StockOpnameScheduler.js`, the services that build the doctor's views (opname session detail, opname adjustment requests, `BatchRepairService.listRepairCandidates`); Tests extend `StockOpnameRoutes.test.js`, `DrugAuditRoutes.test.js`, the scheduler test, `R2FileRouteAccess.test.js` if it lists file routes.

- Staff (guard = the existing `stock_opname.count` guard): `POST /api/stock-opname/sessions/:id/items/:itemId/photos` (multer memory, field `photo`, 15 MB → 413/400 "Ukuran foto maksimal 15 MB.", wrong type → 400 "Foto tidak dapat dibaca. Ambil ulang fotonya."), `DELETE .../photos/:photoId`, `GET /api/stock-opname/photos/:photoId/file` (headers `Cache-Control: private, no-store`).
- Doctor: the same three under the doctor's existing count routes in `routes/drug-audit.js` (find how the doctor's count PUT is mounted and mirror it), plus photos in the doctor views as `photos: [{ id, uploaded_at, url }]` where `url` is the doctor file route.
- Retention: once a day in `StockOpnameScheduler` (WIB, pick a quiet minute; follow the file's existing cron style and its test), calls `purgeExpiredPhotos`, logs counts only.

- [ ] Tests first, fail, implement, pass. Commit `feat(stock-opname): photo routes, photos in the doctor views, 6-month cleanup`.

### Task 3: Screens

**Files:** Modify `staff/public/scripts/pages/stock-opname-page.js`, `staff/public/fragments/pages/content-stock-opname.html` and the doctor's count markup in `content-drug-audit.html` (styles only where possible), `staff/public/scripts/pages/drug-audit-opname.js`; Tests extend `StockOpnamePageShell.test.js`, `DrugAuditPageShell.test.js`.

- Count card: button "Foto rak" → `<input type="file" accept="image/jpeg,image/png,image/webp" capture="environment">`; uploads at once with XMLHttpRequest progress ("Mengunggah 42%"), thumbnail (protected image) with a remove button while the session is open, "Coba lagi" on failure, at most 3. Saving a count without an uploaded photo is not sent: the card shows "Foto rak wajib sebelum menyimpan hitungan." and counts as unsaved for the existing "Kirim" guard. An upload in progress also blocks "Kirim". Works in the doctor's count modal (same module, other API base).
- Doctor views: small thumbnails + upload time on each opname request row (Persetujuan), each counted item of the session detail, each Rapikan Batch card; a click opens the photo in a modal or new view through protected media. Usable at 375 px.
- [ ] Source tests, then a browser check with a copy of the mock harness `C:/Users/nanda/AppData/Local/Temp/claude/s/416280487979/scratchpad/batch-repair-harness` (copy to a new folder `photo-harness`; mock the photo routes): at 375 and 1280 px — no photo → count not sent and the text shows; upload → one POST multipart, thumbnail appears, count then saves; failed upload → "Coba lagi" works; fourth photo refused; remove works; "Kirim" blocked during an upload; doctor tab shows thumbnails; no console errors, no horizontal scroll.
- [ ] Commit `feat(stock-opname): shelf photo on the count card and in Audit Obat`.

### Task 4 (controller): isolated script, docs, release

- Extend `verify-stock-opname-isolated.js`: run the new migration; inject a memory storage; every existing count in the script first adds a photo; new checks: count without photo refused, 4th photo refused, last photo of a counted item cannot be removed, upload after send refused, purge removes only photos older than 6 months.
- CLAUDE.md section, staff version bump, migration before the code, deploy, one real upload on the server.
