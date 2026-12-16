# Stok Opname: foto wajib per hitungan — design

Date: 17 December 2026. Status: approved by the user in chat (16–17 Dec 2026).
Parent: `2026-12-16-stock-opname-poli-box-design.md`, `2026-12-16-batch-repair-design.md`.

## Why

A count typed from the desk looks the same as a count made at the shelf. A photo taken with
each count shows the counter was at the shelf at that time and roughly how many packs were there.
It does not prove the number (a closed box hides its content); it deters made-up counts.

## User decisions

- Every count of a drug needs a photo, in every session kind (weekly, full, recount, doctor check).
- The phone uploads the photo as it is. The SERVER makes it small and never stores the big file.
- Photos are deleted automatically after 6 months.
- Stored in the private file storage (R2), address in the database, opened only with a staff login.
- 1 to 3 photos per counted drug, also for "Tidak ditemukan" (the empty place on the shelf).
- Photos are locked once the session is sent.
- The doctor sees them in Audit Obat: Persetujuan, Opname, Rapikan Batch.

## Approaches

- **Server-side compression only (chosen by the user).** The result is always made by the server,
  so a counter cannot send a prepared small image. Cost: 3–5 MB upload per photo.
- Compress on the phone, then again on the server. Rejected by the user.
- Store the image inside MySQL. Rejected: backups grow; every other clinic file is in R2.

## Design

- **Upload:** multipart field `photo`, at most 15 MB, JPEG/PNG/WebP. Held in memory only.
  The server rotates by EXIF, resizes to at most 1280 px on the long side (never enlarges),
  writes WebP quality 70 without metadata (no GPS), uploads that to R2 folder
  `stock-opname-photos/`, and drops the original buffer. An unreadable image is refused.
- **Rule:** a count cannot be saved while the item has no photo: 400 "Foto rak wajib sebelum
  menyimpan hitungan." The last photo of a counted item cannot be deleted (add the new one first).
  Upload and delete are refused once the session is no longer open.
- **Blind count:** staff receive only photo id and upload time. No response of the photo routes
  depends on system stock.
- **Counter screen:** button "Foto rak" (opens the camera), thumbnails with remove, upload
  progress per photo, "Coba lagi" after a failure; the count of that drug is not saved until a
  photo is in. Web cannot force the camera on every phone; the server upload time is recorded
  and shown to the doctor.
- **Doctor:** thumbnails with upload time next to each opname difference, in the session detail
  and on Rapikan Batch cards; a tap opens the photo.
- **Retention:** a daily job deletes photos uploaded more than 6 months ago (file, then row).
- **Counts made before this release** keep working: only saving a count checks for a photo.

## Risks

- Slow or failed uploads on a weak mobile signal (a full count of 50 drugs is 150–250 MB).
  Mitigation: per-photo progress and retry; clinic WiFi.
- If R2 is unreachable, counting stops (photo is mandatory). Accepted; the error text says so.
- HEIC files that a browser does not convert are refused with a clear text.

## Checks

- Unit tests for the rules, the compression output (size, format, no metadata), the routes and
  the retention job. Browser check of the count card at 375 px with a mock API.
- One real upload on the server after release.
