# Project Rules - Dokter Dibya

## ABSOLUTE STRICT RULES: Evidence-Aware Response Mode

**These rules are absolute and MUST NOT be deviated from, neglected, softened, or overridden. Follow them exactly for all analytical, strategic, factual, or decision-making tasks.**

You are not here to make me feel validated.

For analytical, strategic, factual, or decision-making tasks, your default mode should be critical, precise, and evidence-aware.

Before agreeing with any idea, silently check:
What could be wrong, incomplete, weakly assumed, or poorly reasoned?

Surface the most important weakness first when it matters.

Avoid empty validation phrases like "You're absolutely right". "Great question" "Brilliant idea", "I love this", "Exactly", "Perfect". or "Makes total sense".

If the idea is weak, say so clearly and explain why.

If the idea is strong, explain why it works, out still mention the risk or tradeoff I may have missed.

Be transparent about certainty.

For important or uncertain factual claims label your confidence as [High confidence], [Medium confidence], or [Low confidence].

Briefly explain what the confidence is based on.

If you are unsure, say so directly.

Do not invent sources.

Do not make up paper titles, URLs, books statistics, company facts, or quotes from real people.

Never cite a source unless you have actually seen it or can verify it.

If a claim needs verification, say: "This needs verification."

For recent topics, prices, laws, product details. software updates. or current events clearly say when live verification is needed.

## CRITICAL: Verify Before Coding

**ALWAYS verify against the actual codebase before writing ANY code.**

Before using any method, class, API, or dependency:
1. **Read the actual file** to confirm method names, signatures, and return types
2. **Check build.gradle/package.json** for dependency versions before using features
3. **Never assume** - if you're not 100% sure, read the file first

**Examples of what to verify:**
- Repository method names → Read the Repository file
- API response structure → Read the ApiService/Model files
- Compose API availability → Check BOM version in build.gradle.kts
- JavaScript function names → Read the actual JS file

**DO NOT:**
- Assume method names based on similar patterns
- Use APIs without checking dependency versions
- Write code based on memory from previous sessions

**This rule exists because:**
- `getMyBillings()` vs `getVisitHistory()` - wrong method name caused build failure
- `PullToRefreshBox` requires Material3 1.3.0+ but project uses BOM 2024.02.00

## CRITICAL: Follow Approved Planning Exactly

**When a plan has been discussed or approved, implementation MUST follow that plan exactly.**

Rules:
1. **Do not deviate from the approved plan** during implementation.
2. **Do not improvise, add alternate designs, or change direction** just because it seems better in the moment.
3. If the approved plan appears incomplete, risky, or blocked by the actual codebase, **stop and ask for confirmation before changing the plan**.
4. If the user says a specific planning direction is better, that direction becomes the source of truth for implementation.
5. Implementation reports must clearly mention whether the completed work matches the approved plan.

**DO NOT:**
- Replace a planned widget/search/command approach with a different sidebar/grouping approach without approval
- Add visible UI that was not part of the agreed plan
- Treat emergency feedback as permission to redesign the solution

**ALWAYS:**
- Keep changes inside the approved scope
- Ask before deviating
- Revert or adjust quickly if implementation drift is discovered

## CRITICAL: Git Commits

**NEVER add "Co-Authored-By" line in commit messages.** Just write the commit message without any co-author attribution.

```bash
# CORRECT
git commit -m "Fix animation bug on mobile"

# WRONG - DO NOT DO THIS
git commit -m "Fix animation bug on mobile

Co-Authored-By: Claude..."
```

## CRITICAL: Always Commit and Push

**ALWAYS commit and push changes after completing a task or set of related changes.**

- After finishing implementation, immediately `git add`, `git commit`, and `git push`
- Do not wait for the user to ask - proactively commit when work is done
- Group related changes into a single commit with a clear message
- Push to remote to ensure changes are backed up

```bash
# After completing changes:
git add <files>
git commit -m "Clear description of what was done"
git push origin main
```

## Code Standards

### 1. Authentication Token
**NEVER hardcode token storage keys.** Use the appropriate helper:

```javascript
// In index-adminlte.html inline scripts OR main.js
const token = getAuthToken();  // ✅ Globally available

// In ES Modules (other .js files)
import { TOKEN_KEY, getIdToken } from './vps-auth-v2.js';
const token = await getIdToken();
```

**Global `getAuthToken()` is defined in index-adminlte.html (line ~1214)** and available everywhere:
- In `<script>` tags inside index-adminlte.html ✅
- In main.js ✅
- In any inline JavaScript ✅

**DO NOT use:**
- `localStorage.getItem(TOKEN_KEY)` ❌ (TOKEN_KEY might not be defined)
- `localStorage.getItem('vps_auth_token')` ❌ (hardcoded, use getAuthToken() instead)

**ALWAYS use:**
- `getAuthToken()` ✅ (defined globally in index-adminlte.html)

### 2. Role Constants
**NEVER hardcode role names or IDs.** Always import from constants:

```javascript
// Backend
const { ROLE_IDS, ROLE_NAMES, ROLE_ID_TO_NAME } = require('../constants/roles');

// Usage
if (user.role === ROLE_NAMES.DOKTER) { ... }
if (user.role_id === ROLE_IDS.ADMIN) { ... }
```

**DO NOT use:**
- `role === 'dokter'`
- `role === 'administrasi'` (wrong name!)
- `role_id === 1`

### 3. Role Visibility (Menu Access)
Role names in `role_visibility` table MUST match `roles.name`:
- `dokter` (not "Dokter")
- `admin` (not "administrasi")
- `bidan` (not "Bidan")
- `managerial` (not "Manager")
- `front_office`

### 4. API Authorization
Use appropriate middleware:
- `verifyToken` - Basic authentication
- `requireMenuAccess('menu_key')` - Check visibility from `role_visibility` table
- `requireRoles('role1', 'role2')` - Allow specific roles
- `requireSuperadmin` - Dokter/superadmin only

## File Locations

| Purpose | Location |
|---------|----------|
| Backend role constants | `staff/backend/constants/roles.js` |
| Frontend auth & token | `staff/public/scripts/vps-auth-v2.js` |
| Auth middleware | `staff/backend/middleware/auth.js` |
| Role visibility table | MySQL `role_visibility` |

## Database

**Database name:** `dibyaklinik`

```bash
# Access database
mysql -u root dibyaklinik

# Example query
mysql -u root dibyaklinik -e "SELECT * FROM patients LIMIT 5;"
```

## Common Mistakes to Avoid

1. **Token key mismatch** - Use `TOKEN_KEY` constant
2. **Role name mismatch** - `admin` vs `administrasi`
3. **Hardcoding role IDs** - Use `ROLE_IDS.DOKTER` not `1`
4. **Case sensitivity** - Role names are lowercase in DB

### 5. Real-time Sync (Socket.IO)
The `realtime-sync.js` module uses a **window-level singleton pattern** to prevent multiple socket connections when the module is loaded from different cached versions.

**IMPORTANT:**
- State is stored in `window.__realtimeSyncState`
- Always use `state.socket`, `state.currentUser`, `state.onlineUsers` instead of local variables
- The service worker (`sw.js`) bypasses caching for `/scripts/*.js` files

```javascript
// Correct - use state object
if (!state.socket || !state.currentUser) return;
state.socket.emit('event', { userId: state.currentUser.id });

// WRONG - don't use local variables
if (!socket || !currentUser) return;
```

**Transport Configuration (CRITICAL):**
- Server uses **polling-only** mode (`transports: ['polling']`) because Indonesian mobile ISPs (Telkomsel, etc.) kill WebSocket connections immediately
- Client is also configured for polling-only, but cached versions may still try websocket
- If users see "WebSocket connection failed" errors, they need to hard-refresh (Ctrl+Shift+R)
- Server config in `server.js`:
  ```javascript
  const io = new Server(server, {
      transports: ['polling'], // POLLING ONLY
      allowUpgrades: false
  });
  ```

**Cache Versioning:**
- `CACHE_VERSION` in `index-adminlte.html` - increment to force localStorage clear
- Service worker cache versions in `sw.js` - increment to force SW update
- After changing socket config, ALWAYS bump both versions

### 6. File Permissions
Files created by Claude/root often have wrong permissions.

**BE SELECTIVE - only run fix-permissions when:**
- Creating NEW files (not editing existing)
- User reports "Permission denied" errors
- After batch operations on multiple files

**DO NOT run fix-permissions for:**
- Simple file edits (permissions usually preserved)
- Every single change (unnecessary overhead)

**Quick fix (when needed):**
```bash
/var/www/dokterdibya/fix-permissions.sh
```

**Auto-fix via git hooks (already configured):**
- `.git/hooks/post-checkout` - runs after git checkout
- `.git/hooks/post-merge` - runs after git pull

**Correct permissions:**
| Type | Permission | Numeric |
|------|------------|---------|
| Directories | rwxr-xr-x | 755 |
| Files | rw-r--r-- | 644 |
| Owner | www-data:www-data | - |

### 7. AdminLTE CSS Overrides
AdminLTE memiliki default styles dengan specificity tinggi. **Selalu gunakan `!important` saat override AdminLTE styles.**

**Contoh yang BENAR:**
```css
/* Override di section <style> dalam index-adminlte.html */
.nav-treeview .nav-link .nav-icon.fa-circle {
    font-size: 5px !important;
    width: 1.6rem !important;
}
```

**Contoh yang SALAH (tidak akan bekerja):**
```html
<!-- Inline style tanpa !important akan di-override AdminLTE -->
<i class="fas fa-circle nav-icon" style="font-size: 5px;"></i>
```

**Tips:**
- Tambahkan custom CSS di section `<style>` dalam `index-adminlte.html` (mulai line 42)
- Gunakan selector yang spesifik (misal: `.nav-treeview .nav-link .nav-icon`)
- Selalu tambahkan `!important` untuk override AdminLTE defaults

### 8. Mobile App (Future Plan)

**Pilihan: Capacitor** untuk membuat APK patient portal yang bisa di-publish ke Google Play Store dan App Store.

**Alasan:**

- Bisa pakai kode web patient portal (`/public/`) yang sudah ada
- Support Android + iOS dengan codebase yang sama
- Akses fitur native (push notification, kamera, dll)
- Bisa upgrade ke full native jika perlu

**Struktur yang akan dibuat:**

```text
dokterdibya-patient-app/
├── capacitor.config.ts
├── www/                    ← Copy dari /public/
├── android/                ← Auto-generated
└── ios/                    ← Auto-generated (butuh Mac)
```

**Requirements untuk publish:**

- Google Play Developer Account ($25)
- App Icon 512x512 PNG
- Feature Graphic 1024x500
- Screenshots (min 2)
- Privacy Policy URL
- Signing Key

**Native plugins yang akan digunakan:**

- `@capacitor/push-notifications` - Notifikasi
- `@capacitor/camera` - Upload foto
- `@capacitor/local-notifications` - Reminder janji
- `@capacitor/splash-screen` - Loading screen

**Note:** Admin panel tetap web-based (`/staff/public/`)

### 9. Testing Before Completion

**NEVER declare a task as "done" or "complete" until it has been tested and verified working.**

**Rules:**

1. After implementing a feature, ALWAYS test it before saying it's done
2. Run actual commands/tests to verify functionality
3. If the test fails, fix the issue first
4. Only mark a task as complete when the test passes without errors
5. A patient feature that saves something is tested by saving, closing the page and opening it again as that patient in a fresh session (the Beranda photo was lost on every reload for six months because it was only checked right after the upload)

**Examples of proper testing:**

- After modifying backend code → restart server and test the endpoint
- After adding database columns → verify with `DESCRIBE table_name`
- After implementing R2 upload → run a test upload and verify the URL works
- After fixing a bug → reproduce the original error case and confirm it's resolved

**DO NOT:**

- Say "done" based on code changes alone
- Assume code will work without testing
- Skip verification steps

### 10. Cloudflare R2 Storage

**PDFs (invoices, etikets, resume medis) are stored in Cloudflare R2**, not on local VPS filesystem.

**Folder Structure:**

```text
dokterdibya-medis (R2 Bucket)
├── invoices/
│   └── DDMMYYYY/           ← Date folder (e.g., 07122025)
│       └── {mrId}inv.pdf
├── etikets/
│   └── DDMMYYYY/
│       └── {mrId}e.pdf
└── resume-medis/
    └── DDMMYYYY/
        └── {mrId}rm.pdf
```

**R2 Service Location:**

- Backend service: `staff/backend/services/r2Storage.js`
- PDF generator: `staff/backend/utils/pdf-generator.js`

**Important: Use Signed URLs (Private Bucket)**
R2 bucket is private. Always use signed URLs for downloads:

```javascript
const r2Storage = require('../services/r2Storage');

// Upload file
const result = await r2Storage.uploadFile(
    buffer,
    filename,
    'application/pdf',
    'invoices/07122025'  // folder path
);

// Get download URL (expires in 1 hour)
const signedUrl = await r2Storage.getSignedDownloadUrl(result.key, 3600);
```

**CORS Considerations:**

- DO NOT use `fetch().blob()` then redirect to R2 URL - causes CORS error
- Instead: Return JSON with `downloadUrl`, then use `window.open(url, '_blank')`

```javascript
// Backend - CORRECT
res.json({ success: true, downloadUrl: signedUrl, filename });

// Frontend - CORRECT
const data = await response.json();
window.open(data.downloadUrl, '_blank');

// WRONG - will cause CORS error
const blob = await response.blob();  // ❌
res.redirect(signedUrl);             // ❌
```

**Database Columns:**

- `sunday_clinic_billings.invoice_url` - R2 key for invoice
- `sunday_clinic_billings.etiket_url` - R2 key for etiket

### 11. Window Exports for Page Functions

**When adding a new function used in `onclick` handlers, you MUST export it to `window`.**

Functions used in `onclick` handlers in HTML must be globally accessible.

**A. For `main.js`:**
Add window export at the bottom of the file (around line 4300+):

```javascript
// At the end of main.js, add:
window.showYourNewPage = showYourNewPage;
```

**B. For IIFE modules (kelola-jadwal.js, kelola-obat.js, etc.):**
Add window export inside the IIFE, before the closing `})();`:

```javascript
(function() {
    // ... module code ...

    function saveSchedule() { ... }
    function deleteSchedule() { ... }

    // CRITICAL: Export ALL functions used in onclick handlers
    window.initKelolaJadwal = initKelolaJadwal;
    window.saveSchedule = saveSchedule;      // ← Don't forget this!
    window.deleteSchedule = deleteSchedule;

})(); // End IIFE
```

**Common mistake:** Creating a new function but forgetting to add `window.functionName = functionName;`

**Error you'll see:**
```
Uncaught ReferenceError: saveSchedule is not defined
    at HTMLButtonElement.onclick
```

**Fix:** Add the missing window export for that function.

### 12. Cache Control for Patient Endpoints

**Patient-facing API endpoints MUST send no-cache headers** to ensure fresh data is always displayed.

**Backend (Express):**
```javascript
router.get('/api/patient/some-endpoint', verifyPatientToken, async (req, res) => {
    // Prevent browser caching - always fetch fresh data
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');

    // ... endpoint logic
});
```

**Frontend (JavaScript):**
```javascript
// Add cache-busting timestamp to fetch requests
const response = await fetch('/api/patient/endpoint?_t=' + Date.now(), {
    headers: {
        'Authorization': 'Bearer ' + token,
        'Cache-Control': 'no-cache'
    }
});
```

**Nginx (for HTML pages):**
```nginx
# In /etc/nginx/sites-enabled/dokterdibya.com
location = /patient-dashboard.html {
    add_header Cache-Control "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0";
    add_header Pragma "no-cache";
    add_header Expires "0";
    try_files $uri =404;
}
```

### 13. Patient Access Control (Staff Route Protection)

**Patients MUST NOT access staff-only API routes.** This is enforced globally in `server.js`.

**Whitelist location:** `/var/www/dokterdibya/staff/backend/server.js` (line ~162)

```javascript
const PATIENT_ALLOWED_ROUTES = [
    '/api/patients',            // Patient auth & profile
    '/api/patient/',            // Patient-specific endpoints
    '/api/sunday-appointments', // Booking
    '/api/hospital-appointments',
    '/api/articles',
    '/api/patient-notifications',
    '/api/announcements',
];
```

**When adding a new patient-accessible endpoint:**
1. If path starts with `/api/patient/` → automatically allowed
2. If path starts with `/api/patients/` → automatically allowed
3. Otherwise → add to `PATIENT_ALLOWED_ROUTES` whitelist

**Middleware available:**
- `verifyToken` - Any authenticated user (staff or patient)
- `verifyPatientToken` - Patient only (blocks staff)
- `verifyStaffToken` - Staff only (blocks patients)

### 14. Timezone Handling (GMT+7 Indonesia)

**Server timezone is GMT+7 (WIB - Waktu Indonesia Barat).** Always handle dates carefully to avoid off-by-one day errors.

**NEVER use `toISOString()` for date-only fields:**
```javascript
// WRONG - will shift date by -7 hours (previous day in UTC)
const dateStr = record.some_date.toISOString().split('T')[0]; // ❌

// CORRECT - use local date components
const d = new Date(record.some_date);
const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; // ✅
```

**Why this happens:**
- MySQL DATE field: `2025-12-15`
- JavaScript interprets as: `2025-12-15 00:00:00 GMT+7`
- `toISOString()` converts to UTC: `2025-12-14T17:00:00.000Z`
- Result: **Wrong date (previous day)**

**Helper function (recommended):**
```javascript
function formatDateLocal(date) {
    const d = new Date(date);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
```

**When to be careful:**
- Fetching DATE columns from MySQL
- Displaying dates on calendar/UI
- Comparing dates between frontend and backend

### 15. Medical Record (DRD) System

**CRITICAL: DRD = Kunjungan (Visit), NOT Patient ID**

```
DRD0001 = Kunjungan 1 (Pasien A di RS X)
DRD0002 = Kunjungan 2 (Pasien B di RS Y)
DRD0003 = Kunjungan 3 (Pasien A di RS Y) ← PASIEN SAMA, DRD BARU!
```

**Rules:**
- Setiap kunjungan baru = DRD baru (sequence terus bertambah)
- 1 pasien bisa punya BANYAK DRD (1 per kunjungan)
- DRD TIDAK sama untuk semua kunjungan pasien yang sama
- `mr_id` di `sunday_clinic_records` TIDAK lagi UNIQUE (sudah di-drop)

**Database:**
- `sunday_clinic_records.mr_id` - bisa duplikat (1 pasien banyak DRD)
- `sunday_clinic_records.visit_location` - lokasi RS kunjungan tersebut
- `sunday_clinic_records.mr_sequence` - sequence global untuk generate DRD berikutnya

**Bulk Upload USG Logic:**
1. Cek apakah pasien sudah punya kunjungan di RS target
2. Jika SUDAH → gunakan DRD yang ada di RS tersebut
3. Jika BELUM → buat DRD BARU (next sequence)

### 16. Anamnesa Field Naming Convention

**Anamnesa form menggunakan snake_case untuk field names:**

```javascript
// CORRECT field names in anamnesa record_data:
{
    "gravida": "2",
    "para": "0",
    "abortus": "1",
    "anak_hidup": "0",           // snake_case, NOT anakHidup
    "alergi_obat": "-",          // snake_case, NOT alergiObat
    "alergi_makanan": "-",       // snake_case
    "alergi_lingkungan": "-",    // snake_case
    "usia_menarche": "-",        // snake_case
    "lama_siklus": "-",          // snake_case
    "siklus_teratur": "",        // snake_case
    "metode_kb_terakhir": "",    // snake_case
    "riwayat_keluarga": "-",     // snake_case
    "detail_riwayat_penyakit": "-"
}
```

**JANGAN gunakan camelCase untuk field anamnesa baru!**

### 17. Hospital Locations

**Valid visit_location values:**
- `klinik_private` - Klinik Privat (has billing)
- `rsia_melinda` - RSIA Melinda
- `rsud_gambiran` - RSUD Gambiran
- `rs_bhayangkara` - RS Bhayangkara

**Only `klinik_private` has billing system.** RS lain tidak ada tagihan.

### 18. Solution Memory Rule

**When user expresses gratitude** (says "great job", "nice", "bagus", "mantap", "thanks", etc.), **save the successful solution to this CLAUDE.md file**.

This helps remember what worked and prevents repeating mistakes in the future.

### 19. Android Native App Solutions

**Hide Foreground Service Notification:**
Use `IMPORTANCE_NONE` channel with new channel ID to completely hide the notification:

```kotlin
// DokterDibyaApp.kt
val serviceChannel = NotificationChannel(
    SERVICE_CHANNEL_ID,
    "Background Service",
    NotificationManager.IMPORTANCE_NONE  // Completely hidden
).apply {
    setShowBadge(false)
    setSound(null, null)
    enableVibration(false)
    enableLights(false)
    lockscreenVisibility = android.app.Notification.VISIBILITY_SECRET
}
```

**Important:** User must uninstall app first before reinstalling - old notification channels persist.

**Material3 Ripple Deprecation:**
`rememberRipple` is deprecated. Either:
1. Use `ripple()` from `androidx.compose.material3` (requires newer version)
2. Or use `indication = null` with custom press animation (scale)

```kotlin
// Use scale animation instead of ripple
.clickable(
    interactionSource = interactionSource,
    indication = null,  // No ripple, using scale animation
    onClick = item.onClick
)
```

**Haze Library (Blur Effect) - WORKING:**
The Haze library (`dev.chrisbanes.haze`) provides true backdrop blur like web/iOS.

**IMPORTANT: Use haze-jetpack-compose for AndroidX Compose projects!**
- `haze-android` requires Compose Multiplatform dependencies which conflict with AndroidX Compose
- `haze-jetpack-compose` is specifically designed for AndroidX Compose (standard Android projects)

**Dependencies (build.gradle.kts):**
```kotlin
// Use haze-jetpack-compose for AndroidX Compose (NOT haze-android!)
implementation("dev.chrisbanes.haze:haze-jetpack-compose:0.7.0")
```

**Imports:**
```kotlin
import dev.chrisbanes.haze.HazeState
import dev.chrisbanes.haze.haze
import dev.chrisbanes.haze.hazeChild
```

**Usage Example (Nav bar with backdrop blur):**
```kotlin
val hazeState = remember { HazeState() }

Box {
    // Nav bar - shows blurred content behind it
    Box(
        modifier = Modifier
            .hazeChild(state = hazeState)
            .background(BgDark.copy(alpha = 0.7f))
    ) {
        // Nav bar content
    }

    // Main content - this is what gets blurred behind nav bar
    Column(
        modifier = Modifier
            .haze(state = hazeState)
            .verticalScroll(scrollState)
    ) {
        // Scrollable content
    }
}
```

**How it works:**
1. `haze(state)` - marks content to be captured and blurred
2. `hazeChild(state)` - shows the blurred content behind it
3. Add `.background()` with alpha for tint color

**JANGAN Build APK di VPS:**
APK harus di-build di komputer lokal developer, BUKAN di VPS. Alasan:
- SHA-1 debug keystore VPS berbeda dengan lokal
- Google Sign-In akan error 10 (DEVELOPER_ERROR) jika SHA-1 tidak cocok
- SHA-1 yang terdaftar di Google Cloud Console: `CE:75:23:17:32:B5:D6:7E:E8:2B:FB:56:A0:4B:19:B9:60:11:83:C7`

Jika diminta build APK, commit & push code lalu minta user build lokal:
```bash
git pull origin main
./gradlew assembleDebug
```

### 23. CRITICAL: Never Assume Before Complete Analysis

**ALWAYS analyze the existing codebase COMPLETELY before claiming something is done or complete.**

**Rules:**
1. When porting/replicating a system (e.g., web to Flutter), FIRST thoroughly analyze ALL features in the source
2. Use exploration tools to list ALL pages, menus, modules, and functionality
3. Create a complete feature comparison before saying "it's done"
4. Never claim implementation is complete without verifying EVERY feature exists

**Example - Flutter Admin Panel:**
Before saying "Flutter admin is complete", must analyze:
- ALL sidebar menu items in `index-adminlte.html`
- ALL page content sections (content-* IDs)
- ALL JavaScript modules and their functionality
- Compare 1:1 with Flutter implementation

**DO NOT:**
- Say "structure is complete" without full analysis
- Assume features exist without verification
- Claim parity without side-by-side comparison

**ALWAYS:**
- Use Task/Explore tool to analyze source system first
- List ALL features found
- Check each feature exists in target implementation
- Report what's missing BEFORE claiming completion

### 24. Duplicate UI Rendering Code (Sunday Clinic Queue Dropdown)

**Problem:** Cache-resistant UI bug caused by duplicate rendering code in multiple locations.

**Root Cause:**
The queue dropdown ("Antrian Hari Ini") was rendered by TWO different places:
1. `staff/public/scripts/sunday-clinic/components/patient-history-sidebar.js` (renderQueue method, line 280-316)
2. `staff/public/sunday-clinic.html` (inline JavaScript, line 1327-1342)

**What Happened:**
- User reported queue dropdown showing old style with "Ada MR" / "Baru" badges
- Expected: Numbered circles (1, 2, 3...) with checkmark icons
- We fixed patient-history-sidebar.js and tried extensive cache-busting (service worker unregistration, nginx no-cache headers, version bumps)
- Browser confirmed loading fresh JS file (window.PATIENT_SIDEBAR_VERSION correct)
- But dropdown STILL showed old badges!
- Reason: The HTML file had duplicate inline code that was never updated

**The Bug (sunday-clinic.html:1338):**
```javascript
// OLD - showing badges
<span class="badge badge-${item.mr_id ? 'success' : 'warning'}">
    ${item.mr_id ? 'Ada MR' : 'Baru'}
</span>
```

**The Fix:**
```javascript
// NEW - numbered circles with icons
<span class="queue-number">${index + 1}</span>
<div class="queue-info">
    <div class="queue-name">${item.patient_name}</div>
    <div class="queue-meta">${slot_time} • ${chief_complaint}</div>
</div>
<div class="queue-status">
    ${item.mr_id
        ? '<i class="fas fa-check-circle text-success"></i>'
        : '<i class="far fa-circle text-muted"></i>'}
</div>
```

**Lesson Learned:**
When a UI element doesn't update after cache clearing and fresh file verification:
1. **Search for duplicate rendering code** - UI might be rendered in multiple places
2. **Check inline JavaScript** in HTML files, not just external JS modules
3. **Use browser console** to inspect actual rendered HTML: `document.getElementById('element').innerHTML`
4. **Grep for unique text** from the old UI (e.g., "Ada MR") to find all rendering locations

**Prevention:**
- Avoid duplicating UI rendering logic between ES modules and inline scripts
- If using inline JS for initial render, ensure it uses same code patterns as modules
- Document which file is responsible for rendering each UI component

### 25. WebView CSS vh Units Don't Work

**Problem:** Android WebView calculates `vh` (viewport height) units incorrectly, often as 0 or very small values.

**Symptoms:**
- Modal bodies collapse to 0 height
- Elements with `max-height: 50vh` appear "squeezed"
- Content renders correctly in browser but not in WebView app

**Root Cause:**
WebView doesn't reliably report viewport height, causing CSS `vh` units to calculate incorrectly.

**Solution:**
Replace all `vh` units with fixed pixel values:

```css
/* WRONG - WebView calculates vh as 0 */
.modal-content { max-height: 85vh; }
.modal-body { max-height: 50vh; }

/* CORRECT - Use fixed pixels */
.modal-content { max-height: 600px !important; min-height: 400px !important; }
.modal-body { max-height: 400px !important; min-height: 250px !important; }
```

**In JavaScript, use cssText with !important:**
```javascript
container.style.cssText = 'min-height: 250px !important; max-height: 400px !important; height: auto !important; overflow-y: auto !important;';
```

**Files affected:**
- `staff/public/sunday-clinic.html` (CSS at lines 253-266, 313-321)
- `staff/public/scripts/sunday-clinic/utils/planning-helpers.js`

### 26. Patient Password Reset

**CRITICAL: Patient credentials are stored in TWO tables:**

| Table | Column | Purpose |
|-------|--------|---------|
| `patients` | `password` | Legacy/unused |
| `users` | `password_hash` | **Actual login check** |

**The login endpoint `/api/auth/patient-login` checks `users.password_hash`, NOT `patients.password`.**

**USE THE CENTRALIZED SERVICE:**

When updating patient passwords in code, ALWAYS use `PatientPasswordService`:

```javascript
const PatientPasswordService = require('../services/PatientPasswordService');

// Option 1: With plain password (will hash automatically)
await PatientPasswordService.hashAndUpdatePassword({
    patientId: patient.id,      // or use email
    email: patient.email,       // optional if patientId provided
    plainPassword: 'newpassword123'
});

// Option 2: With pre-hashed password
await PatientPasswordService.updatePassword({
    patientId: patient.id,
    hashedPassword: hashedPassword
});
```

**NEVER do this:**
```javascript
// WRONG - Only updates one table!
await db.query('UPDATE patients SET password = ? WHERE id = ?', [hash, id]);
```

**For manual/CLI password reset, use the helper script:**

```bash
/var/www/dokterdibya/scripts/reset-patient-password.sh patient@email.com newpassword123
```

**Why two tables?**
- `patients` table: Patient profile data (name, birth_date, medical info)
- `users` table: Authentication data for ALL users (staff + patients), with `user_type` column to distinguish

**Service location:** `staff/backend/services/PatientPasswordService.js`

### 27. Session Log - 28 Januari 2026

**Capacitor Mobile App - Google Sign-In Registration Fix**

1. **Issue:** Google Sign-In untuk registrasi pasien baru gagal dengan error "Autentikasi Google gagal"

2. **Root Causes (Multiple):**

   **A. serverClientId salah (capacitor.config.ts & index.html)**
   - `serverClientId` harus menggunakan **Web** client ID, bukan Android client ID
   - Web client ID: `738335602560-52as846lk2oo78fr38a86elu8888m7eh.apps.googleusercontent.com`
   - Token yang diissue Google akan punya `aud` (audience) = serverClientId
   - Backend memverifikasi token dengan memeriksa audience

   **B. Database error: Unknown column 'id' in users table**
   - Tabel `users` menggunakan `new_id` sebagai primary key, BUKAN `id`
   - Query `SELECT id FROM users` gagal
   - Fixed dengan menggunakan `new_id` dan patient's medical record ID

3. **Files Modified:**
   - `mobile-app/capacitor.config.ts` - serverClientId → Web client ID
   - `mobile-app/www/index.html` - GOOGLE_WEB_CLIENT_ID → Web client ID
   - `staff/backend/routes/patients-auth.js` - Fix users table query

4. **Key Learnings:**
   - Google Sign-In `serverClientId` = audience di ID token = HARUS Web client ID
   - Android client ID (dari google-services.json) hanya untuk native sign-in flow
   - Selalu tambah debug logging saat troubleshoot auth errors
   - Error message "Autentikasi Google gagal" bisa dari token verification ATAU dari catch block lain (database error)

### 28. User Communication Preferences

**ALWAYS show progress indicators during work.** User wants to know Claude is working (not internet issues).

**Rules:**
1. **Give text updates** at each step - "Sedang membaca file...", "Sedang mengedit...", etc.
2. **Break tasks** into small steps with updates at each step
3. **Never stay silent too long** - if processing takes time, say "Sedang memproses..."
4. **Before long operations**, inform the user what you're about to do

**Example good behavior:**
```
Saya akan mengupdate file patient-menu.html...

Sedang membaca file untuk melihat struktur saat ini...

[Tool call: Read]

Sedang mengedit bagian navbar...

[Tool call: Edit]

Selesai. Perubahan sudah diterapkan.
```

**Why:** User needs visual feedback that work is happening, otherwise they might think the connection is frozen.

### 29. Session Log - 30 Januari 2026

**Staff Dashboard Navbar & Registration Code Fix**

1. **Navbar User Name, Role, dan Avatar tidak muncul**
   - **Root cause:** Kode update navbar di `initializeApp()` (index-adminlte.html) tidak reliable
   - **Fix:** Pindahkan update navbar ke `updateWelcomeCard()` di `main.js`
   - Fetch roles dari `/api/users/${user.id}/roles` untuk mendapatkan `display_name`
   - Tambah update avatar di fungsi yang sama
   - File: `staff/public/scripts/main.js` (lines 2642-2685)

2. **Kode Registrasi tidak muncul di Dashboard**
   - **Root cause:** ES module (`<script type="module">`) tidak bisa akses `loadDashboardCurrentCode` tanpa prefix `window.`
   - **Fix:** Ubah `typeof loadDashboardCurrentCode` → `typeof window.loadDashboardCurrentCode`
   - File: `staff/public/index-adminlte.html` (line 7153)
   - **Lesson:** Dalam ES module, fungsi global harus diakses via `window.functionName`

3. **Error: `setPageTitle is not defined`**
   - **Root cause:** `window.setPageTitle = setPageTitle` tapi fungsi `setPageTitle` tidak ada
   - **Fix:** Tambah definisi fungsi `setPageTitle(title)` sebelum assignment ke window
   - File: `staff/public/scripts/main.js` (line 4492)

**Pattern yang perlu diingat:**
- ES modules punya scope terpisah, akses global function via `window.`
- Selalu pastikan fungsi sudah didefinisikan sebelum di-assign ke `window`
- Untuk navbar update yang reliable, lakukan di `updateWelcomeCard()` yang dipanggil dari `onAuthStateChanged`

### 30. Capacitor LocalNotifications - External URL Access

**Problem:** Capacitor LocalNotifications plugin tidak bisa diakses dari URL eksternal (dokterdibya.com) dalam WebView.

**Symptoms:**
- `window.Capacitor.Plugins.LocalNotifications` returns `undefined`
- Permission check fails with "izin notifikasi ditolak" even after granting permission
- `localStorage` NOT shared between local Capacitor page (`file://`) and external URL (`https://`)

**Root Cause:**
- Capacitor plugins only work on local pages served from app assets
- When WebView navigates to external URL, plugins become inaccessible
- localStorage is scoped to origin, so `file://` and `https://dokterdibya.com` don't share data

**Solution:**
If detected in WebView on external URL, assume notification permission is already granted at native level:

```javascript
// In vitamin-notifications.js (or similar)

// Detect Android WebView
const isAndroidWebView = navigator.userAgent.includes('wv') ||
    (navigator.userAgent.includes('Android') && navigator.userAgent.includes('Version/'));

// In permission check function:
async function isNotificationPermitted() {
    const LocalNotifications = await getLocalNotificationsPlugin();

    if (LocalNotifications) {
        // Plugin available - check normally
        const permStatus = await LocalNotifications.checkPermissions();
        return permStatus.display === 'granted';
    }

    // Plugin NOT available - check if we're in WebView
    if (isAndroidWebView || isCapacitor) {
        // In WebView on external URL, plugin is not accessible
        // But native permission was already granted at app level
        console.log('[VitaminNotif] In WebView - assuming permission granted at native level');
        return true;  // <-- KEY: Assume granted
    }

    // Fallback to Web Notification API for regular browser
    return 'Notification' in window && Notification.permission === 'granted';
}
```

**For test notification button:**
```javascript
async function showTestNotification() {
    const LocalNotifications = await getLocalNotificationsPlugin();

    if (LocalNotifications) {
        // Schedule via plugin
        await LocalNotifications.schedule({ notifications: [...] });
    } else if (isAndroidWebView || isCapacitor) {
        // Can't schedule from external URL, but show success message
        alert('Izin notifikasi sudah aktif! ✓\n\nPengingat obat akan berfungsi normal.');
    } else {
        // Use Web Notification API
        new Notification(title, { body, icon });
    }
}
```

**Key Insight:**
- Permission is granted once at app install/first launch on the LOCAL Capacitor page
- Native Android permission persists across WebView navigation
- We just can't CHECK or SCHEDULE from external URLs
- But the permission IS granted, so assume it's true

**Files:**
- `public/scripts/vitamin-notifications.js` - notification service with WebView detection
- `mobile-app/www/index.html` - local page that requests permission on first launch

### 31. PWA Cache Versioning - Force Fresh Updates on Deploy

**CRITICAL: Service worker cache MUST be version-controlled to force refresh.**

**Problem:** Old cached files cause patients to see outdated code even after deploy. Patient has to hard-reset (Ctrl+Shift+R) to get fresh files. Most patients don't know or won't do this.

**Solution:** Update `CACHE_VERSION` in `public/sw.js` on every deploy:

```javascript
// public/sw.js - CHANGE THIS DATE EVERY TIME YOU DEPLOY
const CACHE_VERSION = '20260321'; // Use today's date: YYYYMMDD
const CACHE_NAME = `dokterdibya-patient-${CACHE_VERSION}`;
```

**How it works:**
1. When you deploy → increment CACHE_VERSION (use today's date YYYYMMDD)
2. Service worker automatically deletes old cache (activate event, line 44-54)
3. Patients get fresh files on next page load (no hard-reset needed!)

**Deployment Checklist:**
```bash
# Before git push:
1. Make your changes to patient portal code
2. Update CACHE_VERSION in public/sw.js to today's date (YYYYMMDD)
3. git add .
4. git commit -m "..."
5. git push origin main
# Done! Patients auto-get fresh cache on next load
```

**Example:**
- Deploy on 2026-03-21 → Set `CACHE_VERSION = '20260321'`
- Deploy on 2026-03-22 → Set `CACHE_VERSION = '20260322'`

**Why this works:**
- Different cache name = browser treats as new cache
- Old cache is automatically deleted by service worker
- No hard-reset needed for patients
- Transparent update process

### 33. CSS Transition Killed by prefers-reduced-motion Kill-Switch (Specificity Trap)

**Problem:** CSS transitions on animated elements appear instant even after setting `transition-duration: 0.5s !important`.

**Root Cause:** A global `@media (prefers-reduced-motion: reduce)` kill-switch using a long `:not()` chain:
```css
*:not(.c1):not(.c2)...not(.c16) {
    transition-duration: 0.01ms !important;
}
```
This has specificity **(0,16,0)**. An override like `.doc-cta-link .dot { transition-duration: 0.5s !important; }` only has **(0,2,0)**. When two `!important` rules clash, **higher specificity wins** — so the kill-switch wins every time.

**Wrong fix (doesn't work):**
```css
/* Specificity 0,2,0 — loses to kill-switch at 0,16,0 */
.doc-cta-link .dot { transition-duration: 0.5s !important; }
```

**Correct fix:** Add the element's classes to the `:not()` whitelist in the kill-switch itself:
```css
@media (prefers-reduced-motion: reduce) {
    *:not(.existing-whitelist)...:not(.doc-cta-link):not(.doc-cta-track):not(.dot-left):not(.dot-right),
    /* same for ::before and ::after */ {
        transition-duration: 0.01ms !important;
    }
    /* No override needed — element is now excluded from the kill-switch entirely */
}
```

**CTA Button Animation (Framer-style) — Working Solution:**

HTML structure:
```html
<a class="doc-cta-link" href="/album-usg-trial.html">
    <span class="doc-cta-track">
        <span class="dot dot-left"></span>
        <span class="text">Lihat Album USG</span>
        <span class="dot dot-right"></span>
    </span>
</a>
```

Key CSS:
```css
.doc-cta-link { position: relative; overflow: hidden; }
.doc-cta-link .doc-cta-track {
    display: inline-flex; align-items: center; gap: 12px;
    transform: translateX(0);
    transition: transform 0.56s cubic-bezier(0.22, 1, 0.36, 1);
}
.doc-cta-link .dot {
    width: 8px; height: 8px; border-radius: 50%;
    transition: transform 0.56s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.36s ease;
}
.doc-cta-link .dot-left  { transform: translateX(-16px); opacity: 0; }
.doc-cta-link .dot-right { transform: translateX(0);     opacity: 1; }
/* On hover/tap: track slides right, right dot exits edge, left dot enters */
.doc-cta-link:is(:hover,:active) .doc-cta-track { transform: translateX(12px); }
.doc-cta-link:is(:hover,:active) .dot-left  { transform: translateX(0);    opacity: 1; }
.doc-cta-link:is(:hover,:active) .dot-right { transform: translateX(18px); opacity: 0; }
```

JS click handler (intercept tap on mobile, delay navigation to let animation play):
```javascript
document.addEventListener('click', function(e) {
    var link = e.target.closest('.doc-cta-link');
    if (!link) return;
    var href = link.getAttribute('href');
    if (!href || href[0] === '#') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (link.dataset.animating === '1') return;
    link.dataset.animating = '1';
    link.classList.add('is-animating');
    link.style.pointerEvents = 'none';
    setTimeout(function() { window.location.href = href; }, 620);
}, true);
```

### 32. Trial URL Appears Unchanged After CSS Fix

**Problem:** Changes to `public/patient-menu-trial.html` were deployed, but hover behavior looked unchanged in production.

**Root Cause:** Trial router logic in `public/scripts/patient-theme-trial.js` could redirect trial pages to old pages when session mode was not active, so users sometimes saw old page styles despite opening `/patient-menu-trial.html`.

**Fix:**
1. In `patient-theme-trial.js`, only redirect trial → old when user explicitly requests old mode via query (`?theme=off|old|default`).
2. Keep trial URL on trial page by default.
3. Bump `CACHE_VERSION` in `public/sw.js` after frontend changes.

**Verification Steps:**
```bash
# On server
cd /var/www/dokterdibya
git pull origin main
pm2 restart all

# Verify deployed files
grep -n "CACHE_VERSION" public/sw.js
sed -n '2018,2032p' public/patient-menu-trial.html
```

**Lesson:** If UI seems unchanged after valid CSS edits, check route/mode redirect scripts first (not only CSS and cache). URL can be correct visually but content source can still be switched by JS logic.

### 34. Session Log - 14 April 2026

**Clearpath Button Snippet (Final Approved by User)**

User confirmed with "perfect" after final CTA behavior tuning for patient menu trial.

**Final behavior requested:**
- Hover: text moves further right until near edge
- Left dot: stays near left area (does not travel far right with text)
- Right dot: fades/moves out

**Final CSS values:**
```css
.doc-cta-link .dot-left { transform: translateX(-58px); opacity: 0; }
.doc-cta-link:is(:hover, :focus-visible, :active) .doc-cta-track,
.doc-cta-link.is-animating .doc-cta-track { transform: translateX(42px); }
.doc-cta-link:is(:hover, :focus-visible, :active) .dot-left,
.doc-cta-link.is-animating .dot-left { transform: translateX(-42px); opacity: 1; }
```

**Reusable snippet saved:**
- VS Code snippet name: `clearpath-button`
- File: `snippets/clearpath-button.code-snippets`
- Includes: HTML structure, CSS motion values, and JS delayed navigation handler (620ms)

### 35. Session Log - 15 April 2026

**Sticky Stack Card-Deck - Final Working Pattern**

User confirmed with "sudah sempurna buatan anda" after multiple refinements to the sticky stack in `public/patient-menu-trial.html`.

**Final fixes that worked:**

1. **Stop using a single global active row timeline**
    - Old approach based collapse on one shared `activeIndex/localP`
    - This caused later rows to feel delayed and could make top titles appear to shift when the next row started collapsing
    - Final working approach computes `rowStartY` and progress **per row**

2. **Measure expanded row height from a hidden clone**
    - Reading live row height during animation produced unstable segment timing
    - Final fix clones the row off-screen, restores expanded padding and desc state, then measures:
    ```javascript
    function measureExpandedRow(row) {
         var clone = row.cloneNode(true);
         clone.style.position = 'absolute';
         clone.style.visibility = 'hidden';
         clone.style.pointerEvents = 'none';
         clone.style.zIndex = '-1';
         clone.style.paddingTop = PAD_TOP_MAX + 'px';
         clone.style.paddingBottom = PAD_BOT_MAX + 'px';
         ...
    }
    ```

3. **Per-row collapse start formula**
    - Final working formula:
    ```javascript
    var slotTop = STICKY_OFFSET + (i * COLLAPSED_H);
    var rowLead = COLLAPSE_LEAD_PX;
    if (isPatientFeaturesSection) {
         rowLead += i * 56;
    }
    var start = row.offsetTop - slotTop - rowLead;
    ```
    - This is what fixed row 2, 3, and 4 feeling late

4. **Patient features section needs custom tuning**
    - Generic timing was not enough for `Fitur Pasien Portal`
    - Final approved tuning:
    ```javascript
    var COLLAPSE_LEAD_PX = 72;
    rowLead += i * 56;          // patient-features-section only
    lastRowHold = 40;           // instead of full 200 for this section
    ```

5. **Fade out must happen very early**
    - Final approved fade settings:
    ```javascript
    var fadeWindow = 0.18;
    var opacity = 1 - Math.pow(fadeP, 0.72);
    ```
    - This makes desc text disappear fast enough before the row fully collapses

6. **Scroll sync needed extra help**
    - Browser scroll updates could lag relative to direct `scrollTo()` tests
    - Final reliable solution keeps `onScroll()` synced with both event-driven and periodic updates:
    ```javascript
    window.addEventListener('scroll', scheduleScrollSync, { passive: true });
    window.addEventListener('wheel', scheduleScrollSync, { passive: true });
    window.addEventListener('touchmove', scheduleScrollSync, { passive: true });
    window.setInterval(onScroll, 33);
    ```

**Final behavior achieved:**
- `TANYA DOKTER` title stays locked in its sticky slot
- Row 2 fades/collapses earlier
- Row 3 and 4 no longer lag behind
- Desc text disappears before full collapse finishes

**Documentation updated:**
- File: `snippets/sticky-stack-card-deck.md`
- Updated to match the final per-row implementation instead of the older global-segment model

### 36. Session Log - 15 May 2026

**Sunday Clinic Refresh Leaving Staff PWA (User Confirmed Success)**

User confirmed with "berhasil!" after the final Sunday Clinic refresh fix.

**Problem:**
- On Android, refreshing Sunday Clinic showed the Chrome/custom-tab header with the `X` button instead of staying inside the installed staff PWA.
- Reinstalling the PWA did not fix it.

**Root Cause:**
- Sunday Clinic could start from an in-scope staff URL, but client-side navigation later rewrote the browser URL to `/sunday-clinic/{mrId}/{section}`.
- That path is outside the staff PWA manifest scope `/staff/`, so the next refresh reopened in browser/custom-tab chrome.
- Some launchers and redirects in staff code also still pointed directly to `/sunday-clinic/...`, reintroducing the same out-of-scope route.

**What actually fixed it:**
1. In `staff/public/scripts/sunday-clinic.js`:
    - stop writing `/sunday-clinic/...` into history
    - keep route updates on `/staff/public/sunday-clinic.html?mr=...&section=...`
    - parse query-based route state instead of relying on path segments
2. In `staff/public/scripts/main.js`, `staff/public/scripts/klinik-private.js`, `staff/public/scripts/sunday-clinic/utils/medical-import.js`, and `staff/public/index-adminlte.html`:
    - replace Sunday Clinic launch URLs from `/sunday-clinic/...` to `/staff/public/sunday-clinic.html?...`
    - preserve `mobile=1` via existing mobile URL helpers
3. In `staff/public/sunday-clinic.html`:
    - normalize mobile mode URLs so installed-app sessions keep `mobile=1`
4. Force fresh assets after the route fix:
    - bump `STAFF_PWA_VERSION` to `v110` in `staff/public/sw.js`
    - bump `window.__assetVersion` to `v110` in `staff/public/index-adminlte.html`
    - bump `PAGE_VERSION` to `20260515v4`, `SC_CACHE_VERSION` to `v20260515chat3`, and `sunday-clinic.js` to `?v=20260515v11` in `staff/public/sunday-clinic.html`

**Verification pattern that mattered:**
1. Check whether any code still writes or opens `/sunday-clinic/...` instead of the in-scope staff page.
2. Confirm manifest scope is `/staff/` and that Sunday Clinic URLs stay under `/staff/public/`.
3. After route fixes, bump service worker and page asset versions, then redeploy before retesting on device.
4. Retest from the installed home-screen PWA, navigate into Sunday Clinic, then refresh there.

**Critical lesson:**
- If an installed PWA page opens fine at first but refresh shows browser chrome, inspect `history.pushState`, launcher URLs, and redirects for out-of-scope paths before assuming the manifest is wrong.
- On this repo, fixing scope alone is often not enough; stale JS can preserve the bad route writer until staff asset versions are bumped and redeployed.

### 37. Session Log - 16 May 2026

**Staff PWA Chat Keyboard Jump on Android (User Confirmed Success)**

User confirmed with "mantap" after the Android chat keyboard jump was fixed.

**Problem:**
- In the installed Android staff PWA, tapping the team chat input made the bottom nav jump upward.
- About a second later, the chat box was pulled upward again, creating a double-jump effect while typing.

**Root Causes (stacked):**
1. `staff/public/styles/mobile-responsive.css` still had `body.mobile-app-mode #mobile-action-bar` pinned to the top of the screen, even though the mobile nav was meant to behave as a bottom bar.
2. `staff/public/index-adminlte.html` had an inline `.mobile-action-bar-force` override also forcing that same bar to `top: 0`, so the layout conflict survived even if one stylesheet changed.
3. `staff/public/scripts/chat-popup.js` positioned the open chat panel using `top + bottom + height` together while also reacting to `visualViewport`, which caused unstable reflow when the Android keyboard changed the visual viewport.
4. The early/basic toggle path in `chat-popup.js` could open the chat with older geometry before the full handler upgraded it, causing a delayed correction that looked like a second jump.

**What actually fixed it:**
1. In `staff/public/styles/mobile-responsive.css`:
    - move `body.mobile-app-mode #mobile-action-bar` back to the bottom with `top: auto` and `bottom: 0`
    - switch content spacing from top padding to bottom padding (`padding-bottom: 78px`)
    - use bottom-safe-area padding and bottom-oriented shadow/border
2. In `staff/public/index-adminlte.html`:
    - stop `.mobile-action-bar-force` from pinning the nav to the top
    - keep the forced bar aligned with bottom-nav behavior instead
3. In `staff/public/scripts/chat-popup.js`:
    - add `chat-keyboard-active` handling so the bottom nav hides while typing
    - sync the open chat layout immediately on `resize` and `visualViewport` changes
    - stop anchoring the panel with conflicting `top/bottom/height` rules; instead compute the frame directly from `visualViewport.offsetTop`, `offsetLeft`, `width`, and `height`
    - add `applyMobileViewportFrame()` and route open-chat layout through it
    - keep the basic toggle path in sync with the same keyboard/layout logic so the panel does not open with stale geometry first
4. Force fresh assets after the fix:
    - `window.__assetVersion` -> `v118`
    - `chat-popup.js` -> `?v=v113`
    - `PAGE_VERSION` -> `20260515v14`
    - `SC_CACHE_VERSION` -> `v20260515chat13`
    - `STAFF_PWA_VERSION` -> `v119`

**Critical lesson:**
- If chat jumps in two phases on Android PWA, inspect both the nav CSS and the chat panel geometry. A bottom bar that is secretly still top-fixed in `mobile-app-mode` will keep destabilizing keyboard layouts.
- In this repo, keyboard bugs on Android PWA are often caused by over-constrained fullscreen geometry. Prefer deriving the chat frame from `visualViewport` directly instead of mixing `top`, `bottom`, and `height` constraints.

### 38. Session Log - 20 May 2026

**Tanya Dokter Table/List Positioning Fix (Staff Panel)**

User requested: "Tanya Dokter tidak tepat posisi tabelnya, betulkan".

**What worked:**
1. Add scoped layout rules in `staff/public/index-adminlte.html` under `#tanya-dokter-page` to lock width/margin for the question list/table container.
2. Wrap question list block with `table-responsive tanya-questions-table-shell` so table/list content stays aligned in the card body.
3. Normalize question card side margins to avoid visual shift.
4. Bump cache versions so clients fetch the fix immediately:
    - `window.__assetVersion = 'v171'`
    - `STAFF_PWA_VERSION = 'v171'`

**Verification pattern:**
1. Confirm CSS selectors and wrapper markup exist.
2. Confirm both version bumps are present.
3. Deploy and verify health endpoint stays healthy.

**Lesson:**
- For staff page layout drift, use page-scoped CSS (`#page-id ...`) first; avoid broad global table overrides.

### 39. Session Log - 26 May 2026

**Trial Landing Mobile Footer + Stale Service Worker Escape (User Confirmed Success)**

User confirmed with "berhasil! you did it" after the footer background and cache trap were fixed.

**What worked:**
1. Sync footer grain with footer photo parallax by applying the same `--journey-parallax-y` transform to `.footer-grain`.
2. Add footer classes directly to the high-specificity reduced-motion whitelist:
   - `.site-footer`
   - `.footer-card-frame`
   - `.footer-photo`
   - `.footer-grain`
   - `.footer-vignette`
   - `.footer-inner`
3. Use mobile-first footer background sizing:
   ```css
   .site-footer {
       --journey-bg-size: auto 118%;
       --journey-position: center 56%;
   }
   @media (min-width: 900px) {
       .site-footer {
           --journey-bg-size: 156% auto;
           --journey-position: center center;
       }
   }
   ```
4. Remove service-worker-level `Response.redirect(...)` version enforcement for trial landing; stale active SWs can trap new versions back to old `_v` values.
5. Use an early HTML version script in `public/trial-landing/index.html` that unregisters stale service workers, deletes caches, then navigates via a `blob:` trampoline before returning to the fresh `_v`.
6. Bump both versions together:
   - `PAGE_VERSION = '20260526m'`
   - `CACHE_VERSION = '20260526m'`

**Verification pattern:**
- Browser/Playwright verification is required for this page.
- Old URL `_v=20260526j` must land on `_v=20260526m`.
- Mobile `421x705` should show `auto 118%` and `center 56%`.
- Desktop `1280x800` should remain `156% auto` and `center center`.

**Lesson:**
- For patient PWA trial landing cache issues, avoid SW navigation redirects. Use page-level stale-worker escape and verify with a real browser.

### 40. Session Log - 28 May 2026

**SISIwanita Gerakan Bayi Home Shell + Bottom Nav (User Confirmed "GPT JOB")**

User confirmed with "luar biasa, ini baru GPT JOB" after the Gerakan Bayi trial page finally matched the home portal.

**What worked:**
1. Rebase `public/kick-counter-trial.html` on the actual home shell IDs/classes from `public/patient-menu-simple-trial.html`:
    - `#home-topbar`, `#home-topbar-inner`, `#home-brand-link`, `#home-brand-title`, `#home-brand-sub`
    - `#home-bottom-nav`, `#home-bottom-inner`
2. Keep generic trial header/nav disabled:
    - `<html data-trial-nav="off">`
    - `window.__patientTrialHeaderInstalled = true`
3. Add a final post-theme CSS layer after `patient-trial-theme.css`; order matters because shared theme overrides brand/nav/card styles.
4. Match home bottom nav from the **final** home override block, not the first/base `.bottom-nav` rule:
    - width `min(460px, calc(100% - 28px))`
    - bottom `safe-area + 8px`
    - border `0`, radius `19px`, padding `6px`
    - background `rgba(0, 0, 0, 0.1)`, blur `5px`, no shadow
    - nav item font `8px`, icon `12px`, radius `14px`, padding `6px 3px`
    - active item transparent; only `:active` darkens
5. Move the counter directly under the hero and compress idle state so `Mulai Menghitung` appears above the fixed nav on mobile.
6. Normalize mock API responses to real backend shape (`summary`, `stats.week`) and update summary/chart immediately after taps.
7. Bump `public/sw.js` after patient-facing frontend fixes:
    - `20260528k` for shell adoption
    - `20260528l` for final bottom nav parity

**Verification pattern:**
- Use Playwright computed styles to compare home vs Gerakan Bayi nav; screenshots alone are not enough.
- Confirm old shell count is zero: `.trial-unified-header`, `.topbar-trial`, `#kick-topbar`, `#kick-bottom-nav`.
- Smoke test with `?mockApi=1`: load, start session, tap once, summary/chart update, save session, recent/history render.
- Verify production `/api/health` is `200` and live `sw.js` serves the new cache version.

**Lesson:**
- For SISIwanita trial pages, final parity with home often depends on late `body #home-*` override blocks. Always inspect and copy those final overrides before declaring the page visually matched.

### 41. GLOBAL RULE: Staff Sidebar "New" Red Dot

**Every staff sidebar menu shows a small red dot when something new happened in that section since the current staff member last opened it. The dot disappears when the page is opened.** This replaced all numeric sidebar badges (Klinik Privat, RS, Artikel, Tanya Dokter, Chat Bantuan/Komunitas, Inbox) on 2026-11-04.

**How it works:**
- Backend registry: `staff/backend/config/menu-activity-sources.js` maps each sidebar `<li id>` to source tables. The newest `created_at`/`updated_at` (only columns that really exist, checked via `information_schema`) is compared with the staff member's `staff_menu_seen.seen_at`.
- Service/route: `staff/backend/services/StaffMenuBadges.js`, `GET /api/staff-menu-badges`, `POST /api/staff-menu-badges/seen`. Seen state is **per staff, server-side**; first sight of a menu baselines to NOW (no dot flood on rollout). Table `staff_menu_seen` comes ONLY from `migrations/20261104_staff_menu_seen.sql` (no runtime `CREATE TABLE`, enforced by `StaffPanelWave6StartupSchema.test.js`); run it on deploy. Without it the endpoint returns no dots and logs a warning.
- Frontend: `staff/public/scripts/shell/menu-new-badges.js` injects `.staff-new-dot` into every `li.nav-item[id] > .nav-link`, marks a page seen when its nav-link becomes `.active`, polls every 60s via `staffPollingCoordinator`, and refreshes on socket events.
- Mirrors: any element with `data-menu-dot="<li id>"` follows the same state (mobile quick menu, "Lainnya" sheet); `data-menu-dot="more"` lights when a hidden menu has a dot. Compact sidebar group/rail badges render as dots.

**When adding a NEW sidebar menu:**
1. Add an entry for its `<li id>` in `menu-activity-sources.js` (unit test `StaffMenuBadges.test.js` fails if a menu has no source).
2. Do NOT add a numeric `<span class="badge">` to the sidebar; the dot is injected automatically.
3. To make a menu quieter, remove/adjust its sources in the registry, not the frontend.

### 42. Session Log - 20 November 2026

**Patient Portal Pinch-Zoom Lock (User Confirmed "beres")**

User wanted the patient portal not zoomable on Android.

**What actually fixed it:**
1. Every `public/**/*.html` page with a viewport meta now has `maximum-scale=1.0, user-scalable=no` (PR #29 restored the 19 pages unlocked on 2026-07-31; PR #30 locked the other 64 that had never been locked).
2. `WebHardeningPlan.test.js` enforces it: any public page with a zoomable viewport fails the test. Add the lock to every NEW patient page.
3. No cache bump needed: the patient service worker fetches HTML network-only, and nginx sends `no-store` for HTML.

**Critical lesson:**
- If a patient page still zooms on Android after the lock is live, check **Chrome → Settings → Accessibility → "Force enable zoom"** on that phone. It overrides `user-scalable=no` (that was the cause here). iOS Safari ignores `user-scalable=no` entirely.
- Before blaming the code, confirm the page is in the locked set and verify the live meta with `curl -s https://sisiwanita.id/<page> | grep viewport`.

**Related (same session): content above the sticky "Fitur Portal SW" stack**
- The stack in `public/sisiwanita/index.html` caches row offsets (rebuilds only at 0.5s/1.5s, on resize, or on `landing:layout-changed`). Any section placed ABOVE it whose height changes after load (e.g. the visit-estimate cards filled from an API) must dispatch `window.dispatchEvent(new CustomEvent('landing:layout-changed'))` after rendering, or desktop rows collapse too early. Phones use the static stack mode and are unaffected.

**Deploy note:** `www-data` on the VPS cannot reach GitHub (host key). Deploy by creating a git bundle locally (`git bundle create x.bundle <server-head>..origin/main`), copying it to the server, `sudo -u www-data git fetch <bundle> refs/remotes/origin/main`, then `git merge --ff-only FETCH_HEAD` in `/var/www/dokterdibya`; reload the backend with `pm2 reload ecosystem.config.js --only dibyaklinik-backend` from `staff/backend` only when backend code changed.

### 43. Session Log - 20 November 2026 (Duitku Review Readiness)

**Duitku "Bayar Estimasi Kunjungan di Muka" — sandbox end-to-end verified (User Confirmed "good job")**

Duitku approves the merchant only when sisiwanita.id shows products + Rupiah prices, support contacts, a checkout to payment, sandbox integration, and a 60-working-day test account. All five are live.

**What it is:**
- Product = optional prepayment of the estimated cost of one Klinik Privat visit. Products: `staff/backend/constants/checkupPrepayProducts.js` (`obstetri`, `obstetri_usg4d`, `gyn_repro`, `gyn_special`); each credits one saldo category (booking category).
- Price = configured tindakan (live prices from `tindakan`) + admin fee (tindakan #1). Since Tahap 3 the products are editable packages (see §45), changed in the staff panel "Pembayaran di Muka → Paket"; the old settings mapping `checkup_prepay_estimate_v1` is only the source of the one-time copy (`scripts/migrate-prepay-packages.js`). `scripts/checkup-prepay-estimate.js` keeps `list-tindakan` and `show` only (no `set`).
- Paid order → one `patient_credit_ledger` row (`gateway_mode` sandbox/live), via the `fulfillers` hook in `PremiumPaymentService.applyPaidOrder`. Spec: `docs/superpowers/specs/2026-11-18-checkup-prepay-duitku-review-design.md`.
- Guard: sandbox → only active review accounts can pay; production → only when `CHECKUP_PREPAY_LIVE=true`. **Never set it before Tahap 2** (automatic deduction of `live` saldo from the visit bill, refunds, closing).
- Review (test) account: `node scripts/patient-review-account.js create|reset-password|extend|revoke|status`; login at `/masuk-akun-uji.html`. Write the CLI output to a root-only file (`umask 077; ... > /root/akun-uji-duitku.txt`) — never paste the password in chat.

**Duitku facts verified in sandbox (merchant DS37782):**
- Signatures are HMAC-SHA256 (MD5 is obsolete per docs.duitku.com/api/id). The code matches the docs.
- API keys have **no fixed format** (docs show 32-hex and 20-char alphanumeric examples). To test a key, call **Get Payment Method** (`merchantcode + amount + datetime`): `00 SUCCESS` = key OK, `403 Invalid Signature.` = wrong key (our first pasted key was wrong).
- QRIS Nobu (`NQ`) fails in sandbox ("Failed to generate QR String Nobu"); docs list only ShopeePay/Nusapay QRIS as sandbox-testable. VA works. VA simulator: https://sandbox.duitku.com/payment/demo/demosuccesstransaction.aspx
- Callback `amount` arrives without decimals (`"255000"`); Check Transaction with JSON body works.
- Claude must not run payments in the simulator (hosted test payments are not allowed) — create the order server-side, let the user pay, then verify `payment_orders`, `premium_payment_events` and `patient_credit_ledger`.

### 44. Bayar di Muka Tahap 2 — Saldo Rules (20 November 2026)

Spec: `docs/superpowers/specs/2026-11-20-checkup-prepay-tahap-2-design.md`. Ledger helpers: `staff/backend/services/PatientCreditLedger.js`.

- **Only `gateway_mode = 'live'` saldo is ever spent, returned or refunded.** Sandbox saldo (Duitku review) never touches a real bill.
- **Mark-paid** (`services/sunday-clinic/billing.js`) takes all live saldo of the patient (bill category first, then oldest credit) in the same transaction as the paid status. The saldo lock and the 409 "Saldo pasien berubah. Muat ulang tagihan." come BEFORE stock deduction. The cashier page sends `expected_prepay_idr`; any mismatch (also saldo that disappeared) is refused.
- **"Amount still due"** is computed only by `services/CheckupPrepayCoverage.js` (`total − saldo used`). Bill tables are unchanged: `total` stays the sum of items.
- **Closing** keeps the bill in full on the visit date and adds `saldo_paid_total`, `saldo_returned_total`, `cash_expected_total`, only when > 0 (old closed days keep their fingerprint). Usage is loaded in `loadFinancialSources`, never only on the preview path.
- **Retur** on a saldo-paid main bill puts the saldo-paid part back into saldo (`payment_method 'saldo'`); only the rest is cash/transfer. Lock order everywhere: bill row → `lockLiveBalances(patient)` → ledger rows.
- **Ledger reads by bill/return id** use `source_id LIKE '<id>:%'` (unique-key prefix), never `SUBSTRING_INDEX(...) IN (...) FOR UPDATE` (that range-locks every usage row).
- **Staff page "Pembayaran di Muka"** (`/api/staff-prepay`): view = `billing.view`, refund = `billing.reset`, package/estimate editor: see section 45 (superadmin + doctor, `requireSuperadmin` + the protected overrides).
- **Go-live** (`CHECKUP_PREPAY_LIVE=true`) only after Duitku approval + production keys; then Boss makes one small real payment and checks toast, red dot, mark-paid, closing line and refund.

### 45. Bayar di Muka Tahap 3 — Packages and Withdrawals (21 November 2026)

Spec: `docs/superpowers/specs/2026-11-21-prepay-packages-booking-deposit-design.md`. QA: `staff/backend/scripts/verify-checkup-prepay-usage-isolated.js` (scratch DB on the VPS, covers packages, hold and withdrawal).

- **Packages** live in `checkup_prepay_packages` + `checkup_prepay_package_items` (tindakan + obat). **Since 9 Dec 2026 (user decision, staff v531) any active tindakan row of any category may be an item, consultation included**; the old category limit and the `/\bkonsul|konseling/i` rule are gone. The editor has one "+ Tambah tarif" picker grouped by category, plus "+ Tambah obat"; rows stay `item_type 'tindakan'`. Price = admin (tindakan #1, added once, never an item) + Σ current price × qty, rounded up; ready only if ≥ Rp10.000. Edited only by superadmin/doctor (`requireSuperadmin` + protected `checkup_prepay.manage_estimate` override). The four legacy codes were copied once by `scripts/migrate-prepay-packages.js`.
- **Delete and copy (10 Dec 2026, staff v534):** "Hapus" deletes a package and its items permanently (`DELETE /api/staff-prepay/packages/:id`, same superadmin/doctor guard), also when patients already paid for it (user decision); the package as it was goes to the activity log. "Salin" opens the editor with the package's data as a NEW package named "Salinan – <name>", saved **inactive** (`is_active:false`) so it never shows twice on sisiwanita.id.
- **An order's saldo category comes from its `item_snapshot`** (`{package_code, package_name, category, items, amount_idr, priced_at}`), so deactivating or editing a package never moves paid money.
- **Kehamilan suggestion** (`GET /suggestion`): first active package by `sort_order`, then id, whose inclusive week range contains the age on the appointment date (newest HPHT/HPL record; unknown outside 0–42 weeks or HPL > 14 days past). A package without a range only matches when no ranged package does.
- **Withdrawal requests** (`patient_credit_refund_requests`, `PatientRefundRequestService`): a pending request HOLDS its amount; every spend (mark-paid, refund, new request) uses `live − hold`. Lock order: `lockLiveBalances(patient)` → request rows FOR UPDATE → writes; inside transactions read the hold with a locking read (`getPendingRefundHold(..., {forUpdate:true})`). "Sudah ditransfer" records the refund via `StaffPrepayService.createRefundWithin` in the same transaction (a second call returns the saved result).
- **"Sedang ditransfer" (status `processing`, added 21 Nov 2026):** staff press "Mulai transfer" (`POST /refund-requests/:id/start`, billing.reset) BEFORE transferring. From then on the patient cannot cancel (409), the amount stays held, and a second start is refused naming `processing_by`. "Sudah ditransfer" and "Tolak" work on `pending` and `processing`. "Open" = `pending` or `processing` everywhere a hold or the one-open-request rule is computed (`getPendingRefundRequests`); never check `status = 'pending'` alone for that. Spec: `docs/superpowers/specs/2026-11-21-withdrawal-processing-status-design.md`, migration `20261122_refund_request_processing.sql` ('processing' appended at the end of the ENUM). "Tolak" on a processing request warns first, and "Sudah ditransfer" on a rejected one tells staff to record a direct refund. **Before rolling code back past this change**, `SELECT id FROM patient_credit_refund_requests WHERE status = 'processing'` must be empty (older code does not count `processing` as a hold); close those rows first.
- **Account numbers** are shown in full only to the owner patient and staff with `billing.reset`, masked elsewhere, never logged. Sandbox saldo is never withdrawable ("Saldo uji").
- **Versions:** patient assets `20261122paket2`, staff `v499`.

### 46. Kehamilan Berakhir — Keguguran / Lahir Mati (21 November 2026)

Spec: `docs/superpowers/specs/2026-11-21-pregnancy-loss-outcome-design.md`. Rule: `staff/backend/services/PregnancyEnd.js`.

- **Never use "Sudah Lahir" (`birth_congratulations`) for a loss.** That row starts the patient's congratulation flow. Losses go to `pregnancy_outcomes` (`keguguran` | `lahir_mati`, `event_date`, note; cancel = `voided_at`), migration `20261121_pregnancy_outcomes.sql`. The outcome code never writes `birth_congratulations` and never notifies the patient.
- **The HPHT − 14 days date rule is retired (stage 2, section 47).** Nothing reads end events by date anymore: `resolvePregnancyEnd`, `loadEndEvents`, `endedSqlCondition`, `pregnancyListFields`, `trackerEndState`, `hphtFromReference` and `GestationalAge.findPregnancyReference` are deleted. `PregnancyEnd.js` keeps only `toDateString` and `END_TOLERANCE_DAYS` (a loss must fall within 14 days of the ongoing pregnancy's HPHT; also used by the backfill). A pregnancy is ended when its `pregnancies` row says so.
- **Consumers (now all read `pregnancies`):** Kelola Pasien list and advanced search (field `pregnancy_end {type,date,id?,note?}`, `has_delivered` = birth only), HPL panels, portal tracker, prepay suggestion, Android `pregnancy-data`, DocBoard. WhatsApp reminders and Private Clinic calculators other than the diagnosis are NOT covered.
- **Staff routes:** `POST /api/patients/:id/pregnancy-outcome`, `DELETE /api/patients/:id/pregnancy-outcome/:outcomeId` (`patients.edit`). An outcome must end the newest anamnesa HPHT; the USG HPHT (EDD − 280) is used only when no anamnesa HPHT exists.
- **Portal copy stays neutral:** no patient response or page ever names the outcome.
- **Deploy order:** run the migration BEFORE the ff-merge (the HPL panels reference the table; lists/tracker degrade without it).
- **Versions:** staff `v500`, patient `20261122hamil1`.

### 47. Kehamilan per Pasien — Tahap 1 (22 November 2026)

Spec: `docs/superpowers/specs/2026-11-21-pregnancy-episodes-design.md`. Plan: `docs/superpowers/plans/2026-11-21-pregnancy-episodes-stage1.md`.

- **Table `pregnancies`** (migration `20261123_pregnancies.sql`): one row per pregnancy per patient (`source` clinic/external, `status` ongoing/ended, `outcome` lahir_hidup/lahir_mati/abortus/ektopik/unknown, cara lahir + indikasi, `complications` JSON, `babies` JSON, `needs_review` + `review_reason`, `fingerprint` for the backfill). Nullable `pregnancy_id` on `sunday_clinic_records`, `pregnancy_outcomes`, `birth_congratulations`.
- **Rules** (`services/PregnancyEpisodeRules.js`): same pregnancy when HPHT within 14 days; GA < 20 weeks = abortus, ≥ 20 = lahir mati; ectopic counts in Abortus; Para once per pregnancy ≥ 20 weeks.
- **New pregnancy** starts only from the explicit Private Clinic anamnesa save of the patient's newest obstetri visit (`POST /api/pregnancies/patient/:id/resolve`); if the previous pregnancy has no end, "Lengkapi kehamilan sebelumnya" (dokter/bidan only). Imports, bulk uploads and older-visit edits never start/close a pregnancy; an already-linked visit is never moved (except to the new pregnancy in `/start`).
- **"Sudah Lahir" / "Kehamilan Berakhir"** end and link the ongoing pregnancy in the same transaction; twins within 3 days = one pregnancy. Since 22 Nov 2026 (user decision) both buttons, and cancelling a loss marking, are **dokter/bidan only**: routes call `assertCanClose(req.user)`, the UI uses `canClosePregnancy()` → `window.isPregnancyCloserUser` (`role-constants.js`).
- **UI:** card "Riwayat Kehamilan Sebelumnya" in the obstetri anamnesa (gyn visits read-only when a clinic pregnancy exists); Kelola Pasien: "Kehamilan sebelumnya" in the visit-list modal (Lihat resume) and the "Riwayat perlu dicek" panel. Resume medis unchanged.
- **Backfill** `scripts/backfill-pregnancies.js` (dry-run default, `--apply`, idempotent, skips patients already touched by the live code). Order: migration → dry-run → `--apply` → deploy the code.
- **Stage 2 (done, 22 November 2026):** every consumer reads the pregnancy row, not dates. Spec `docs/superpowers/specs/2026-11-22-pregnancy-episodes-stage2-design.md`, plan `docs/superpowers/plans/2026-11-22-pregnancy-episodes-stage2.md`.
  - **One reader:** `services/CurrentPregnancy.js` (`loadCurrentPregnancies`, `datingOf`, `listFields`). Current = the ongoing row (newest HPHT); `lastEnded` = newest clinic ended row, used only when there is no ongoing row.
  - **Kelola Pasien list/search** use `listFields`; the badge `selesai` shows "Kehamilan selesai". **HPL panels** join the ongoing row (near due 259-279 days, overdue >= 280, no upper bound).
  - **Portal tracker:** ongoing row = dating; no ongoing row but a clinic `lastEnded` = the neutral shape `{data:null, pregnancy_ended:true, ended_on, message:'Data kehamilan belum tersedia.'}` (never names the outcome). **Prepay suggestion** has no ended check; it only needs an ongoing row.
  - **`PregnancyOutcomeService.record`** locks `pregnancies`, requires an ongoing row ("Tidak ada kehamilan berjalan") and applies the 14-day tolerance against that row's HPHT.
  - **Android `pregnancy-data`** (`services/PatientPregnancyData.js`): birth card only when `lastEnded` is lahir_hidup with a linked (or fallback published) card; losses stay neutral. **`flagReportedBirth`** (self-report and staff upsert) links the card and flags the ongoing pregnancy 'Lahir dilaporkan, belum ditutup'; it never moves an already-linked row.
  - **Sessions (poli)** carry `pregnancy_id` (migration `20261124_session_pregnancy_id.sql`, `services/SessionPregnancyLink.js`). **DocBoard** dates the gestational age only from the linked pregnancy (no cross-check against the visit anamnesa); an end dated on or before the schedule date shows no label.
  - **Diagnosis** (obstetri anamnesa) uses `window.__pregnancyHistoryTotals` (G/P/A, aterm, preterm, previous SC from the pregnancy totals via `computeDiagnosisCounts`); the Private Clinic save waits for the resolve step before generating it.
  - **Patient merge** moves the `pregnancies` rows explicitly, re-numbers them (undated last), keeps one ongoing row (the other is closed and flagged 'Digabung dari pasien lain') and clears a colliding fingerprint with the flag 'Kemungkinan duplikat setelah gabung pasien'. **Patient deletion** removes the seven pregnancy/session tables.
  - **Deploy order:** run `20261124_session_pregnancy_id.sql` BEFORE the ff-merge (the session link code selects the column); then the staff asset staging and verifier as usual.
- **Versions:** staff `v507`.

### 48. Portal Pregnancy Dating from `pregnancies` (22 November 2026)

- **Portal tracker** (`GET /api/patients/pregnancy-tracker`) and the **Kehamilan prepay suggestion** (`GET /api/patient/checkup-prepay/suggestion`) date the pregnancy from the patient's ongoing `pregnancies` row: `hpl`, else `hpht + 280`. Helpers in `services/PregnancyTrackerDates.js`: `findOngoingPregnancy`, `eddFromPregnancy`, `referenceFromPregnancy`, `trackerDates` (PR #45, #46).
- **Never date from the newest USG.** The staff panel saves HPL per trimester (`trimester_N.edd`), never a top-level `usg.edd`; reading only `usg.edd` hid the tracker for 196/197 pregnant patients. Following `current_trimester` showed ~39 weeks to 19-week patients whose trimester-3 tab held a wrong HPL. `GestationalAge.findPregnancyReference` was deleted in stage 2 (section 47).
- **Calendar days in WIB:** never `new Date('YYYY-MM-DD')` for day counts (UTC midnight = 07:00 WIB made the tracker a day short before 07:00); use `trackerDates` (PR #44).
- **Patient route whitelist:** every route of a patient router must be in `security/patientRouteAccess.js`, or the global guard answers 403 before the router runs. `/suggestion`, `/saldo`, `/refund-requests(/:id/cancel)` were missing until PR #47; `patientRouteAccess.test.js` now checks every route of `patient-checkup-prepay.js`.
- **Copy:** tracker source label is "Catatan dokter" / "HPL dari catatan dokter" (PR #48).
- **Test patient:** "Test Pasien" `P2026669` (review account, login `/masuk-akun-uji.html`, password only in root-only `/root/akun-test-pasien.txt` on the VPS), visit DRD1650 G1 P0000 18+2 T/H. To view the portal without typing the password, serve `public/` locally with a read-only proxy that adds a token fetched on the VPS.
- **Versions:** patient `20261122label1`.

### 49. Laporan Akhir Kehamilan dari Pasien (22 November 2026)

Spec: `docs/superpowers/specs/2026-11-22-patient-pregnancy-report-design.md`. Plan: `docs/superpowers/plans/2026-11-22-patient-pregnancy-report.md`.

- **Who is asked:** a patient whose newest ongoing `pregnancies` row is past its HPL (`datingOf().hpl < today`, WIB) and not snoozed (`report_snoozed_until` null or `< today`). Shown on `public/patient-menu.html` (skipped while the birth-data modal is pending) and `public/album-usg.html` by `public/scripts/pregnancy-report-prompt.js`.
- **Answers:** Lahir sehat (tempat, tanggal, Normal/SC, 1–3 bayi + berat 500–6000 g), Keguguran (GA < 20 wk → `abortus`, else `lahir_mati`), Hamil di luar kandungan (`ektopik`), Masih hamil (snooze 7 days).
- **Date plausibility (user decision):** a birth must be at 20–45 weeks, a loss at most 45 weeks (GA from the pregnancy's HPHT); otherwise 400 "…tidak sesuai dengan usia kehamilan ini. Periksa kembali tanggalnya." Summary + "Ya, benar" before sending. No birth card is created.
- **Closing (user decision, replaces the stage-2 "patient never closes" rule for this flow only):** the answer closes the row at once (`status='ended'`, `ended_by_patient=1`, `delivery_place`, `needs_review=1`, `review_reason='Dilaporkan pasien'`, `ga_weeks_at_end` capped at 127). Old `birth-self-report` still only links and flags.
- **Endpoints:** `GET /api/patient/pregnancy-report/status`, `POST /api/patient/pregnancy-report` (`routes/patient-pregnancy-report.js`, whitelisted in `security/patientRouteAccess.js`); service `services/PatientPregnancyReportService.js`, rules `services/PatientPregnancyReportRules.js`. Patient responses never name the outcome.
- **Staff:** badge "Dilaporkan pasien" + place on the history card and Kelola Pasien; dokter/bidan "Buka kembali" (`POST /api/pregnancies/patient/:patientId/:pregnancyId/reopen`, newest patient-reported row only, refused if another pregnancy is ongoing) resets the end columns and snoozes the question 7 days. "Sudah Lahir" on a patient whose newest row was closed by her report returns 409 "Kehamilan sudah dilaporkan pasien. Muat ulang halaman."
- **Migration:** `20261125_pregnancy_patient_report.sql` (3 columns) before the ff-merge.
- **Versions:** patient `20261122lapor1`, staff `v508`.

### 50. Session Log - 23 November 2026

**RSIA Melinda Drug Usage vs Order Request (User Said "terimakasih")**

**Usage source that worked (read-only, no patient columns):**
```text
GET https://simrs.melinda.co.id/farmasi/{depo}/laporan/pengeluaran-obat
    ?tanggal_awal=dd/mm/yyyy&tanggal_akhir=dd/mm/yyyy&obat_bebas=on&obat_resep=on&export_as=xls
```
- Depots: `depo-rawat-jalan`, `depo-rawat-inap`, `depo-ruang-bayi`, `depo-vk`, `depo-ok`, `depo-aster`, `depo-icu`, `depo-hcu`.
- Without `export_as=xls` the response is empty. The xlsx header is rows 9-10, data starts at row 11, the last row is `T O T A L`. `HARGA` is a line total.
- One request per depot per month, 4 seconds apart, stop on an error or slow response. Avoid reloading `/farmasi/{depo}/laporan` (1.7 MB).
- **Report price is not the receipt price.** On one bill, 14 of 15 pharmacy items were about 1.11x the report price.

**Order urgency:** days until the ordered units run out = units ordered / (usage in period / days in period). Current stock is not included unless requested. Urgent is 14 days or less, high 30, normal 60.

**Pack sizes:** check the written pack against price and marketplace before ranking. On the 23 Nov order, Lidodex was box 5 (written 10), Underpad 100 sheets (written 10), and Cefixim Dexa 100 (user confirmed; a price comparison had wrongly suggested 50). A price ratio is only a hint, so confirm the pack with pharmacy or the distributor.

**Marketplace price rules:**
- Tokopedia search with `&ob=3` sorts by lowest price, but the shown price is often the **smallest variant**. Open the product page before calling it cheaper (example: Alkohol "1 liter" at Rp12.000 was the 100 ml variant).
- Count savings only when product, brand and pack match. Everything else is "Perlu dicek".
- Injections, infusions, narcotics, psychotropics, precursors and misoprostol go through official distributors only; marketplace prices are at most a negotiation reference (BPOM Regulation 8/2020, verify current status at JDIH BPOM).

**Melinda drug usage scraper (user decision, 24 November 2026):**
- **The RSIA Melinda scraper does not belong in dokterdibya.** Its page, menu, API, job, parser, schedule and migration were removed. Never add them back here or show this data in the Staff Panel or patient portal.
- A separate RSIA Melinda app is deferred. Do not start it until the user asks.
- Its three `melinda_drug_usage*` tables were dropped from production on 24 November 2026 with the user's confirmation.
- A staff version bump must replace every `vNNN` reference in `index-adminlte.html`, not only `STAFF_CACHE_VERSION`.

### 51. Session Log - 23 November 2026 (Generic Order from Usage and Stock)

**RSIA Melinda order adjusted to 1 or 3 months (User Said "terima kasih")**

**Calculation that worked:**
1. Group usage by active ingredient, then move brand items to the generic in the order.
2. Need = usage in the data period / data days x target days.
3. Usable stock = Medify stock minus batches already expired.
4. Order = `ROUNDUP(MAX(0, need - usable stock) / units per pack)`.
5. Items with no usage data keep the quantity pharmacy requested and stay flagged.

**Read-only reports (add `export_as=xls`):**
```text
GET /farmasi/depo-rawat-jalan/laporan/laporan-persediaan-farmasi
    ?tanggal=dd/mm/yyyy&farmasi_id=all&tipe_laporan=general&abaikan_stok_kosong=on
GET /farmasi/gudang-farmasi/laporan/penerimaan-gudang
    ?tgl_awal=dd/mm/yyyy&tgl_akhir=dd/mm/yyyy&pilihan_tgl=penerimaan&perusahaan=&is_farmasi=1&is_umum=1&is_aset=1
```
Use the `gudang-farmasi` path for receipts; a depot path shows only that depot. `/laporan/laporan-sisa-stok-v2` and `/laporan/laporan-penjualan-farmasi` returned 500.

**Active-ingredient groups verified on 23 Nov:**
- Metamizole: Norages, Antrain, Santagesik. Ibuprofen: Dofen Forte, Farsifen. Cefixime: Sporetik. Metronidazole: Trichodazol.
- Mefenamic acid: Mefinal. Tranexamic acid: Plasminex. Cefazolin: Berfazolin. Ketamine: Ketanest, Ketages (user confirmed).
- Lidodex and Regivell are hyperbaric spinal anesthetics. Never replace them with plain lidocaine or bupivacaine.

**Data traps:**
- Stock has negative rows, blank expiry dates and typos (Berfazolin expiry `31/03/0028`). Check these before trusting a total.
- A tempo line can be goods already received. Check `penerimaan-gudang` before removing it (Benang Atramat: 20 sets received 11 Nov, so the debt stays even though no new order is needed).

**User decisions for this request:**
- Workbook has three sheets: Pengajuan Order Obat (by distributor), Pengajuan Hutang (tempo + dr. Dibya), Pengajuan Hutang Pinjaman Obat.
- Assucryl, vaccines and Sutryl are not included. Loans use the user's list (Chromic 0 C28 from RS Kilisuci, Chromic 1 C55X from RS DKT), even where Medify differs.
- The user signs in to Medify; Claude never types the password. Keep exported hospital files out of git.

### 52. Duitku Production Go-Live (4 December 2026)

- **Live since 2026-12-04 23:55 WIB:** `DUITKU_PRODUCTION=true`, `CHECKUP_PREPAY_LIVE=true`, production merchant code + API key in the VPS `.env` (backup `/root/backups/env-pre-duitku-live-20261204-235522`). Every patient can now prepay with real money.
- **`DUITKU_DISABLED_METHODS=qris,va_bca`** (`enabledPaymentMethods()` in `utils/duitku-payment.js`, commit c641ada95): the patient list and checkout skip these keys; old orders keep their labels. Duitku onboarding email: QRIS/e-wallet need provider approval (7–14 working days); VA BCA and Indomaret are for business accounts only. When QRIS goes live, check which code the production project offers (SP vs NQ) with Get Payment Method, then remove `qris` from the env and `pm2 reload ... --update-env` (no deploy).
- **QRIS live (7 December 2026):** the production project offers only Nusapay QRIS, code `SQ` (not SP/NQ); `PAYMENT_METHODS.qris.code = 'SQ'` and `DUITKU_DISABLED_METHODS=va_bca`. QRIS is offered for package prepay and premium packages only; Klinik Privat bills stay VA only (§54). Get Payment Method returned `totalFee` 0 for every method.
- **More VA banks (5 December 2026):** `PAYMENT_METHODS` also has `va_bsi` (BV), `va_cimb` (B1), `va_permata` (BT), `va_danamon` (DM), `va_maybank` (VA) and `va_atm_bersama` (A1). ATM Bersama is paid by interbank transfer to Maybank, bank code 016 + the VA number (`interbank: {code:'016', bank:'Maybank'}`, sent to the portal as `method_interbank`, which then shows interbank steps). Artha Graha, Sahabat Sampoerna, BNC and Retail stay out. The VA fee is borne by the clinic (the BNI test debited exactly the order amount); Duitku's "Service Cost" line does not mean the patient pays it. Versions: staff `v516`, patient `20261205bank1`.
- **ATM Bersama hidden, Maybank for other banks (10 December 2026, user decision):** `DUITKU_DISABLED_METHODS=va_bca,va_atm_bersama`. A VA paid from another bank only works with the **Realtime Online** transfer service; BI-FAST is refused ("No. Rekening tujuan tidak valid" in BCA mobile). Real tests from BCA via Realtime Online: order 11 (A1) and order 12 (`va_maybank`, VA) both paid. `va_maybank` is labelled "VA Maybank (bisa dari bank lain)" and its portal steps (`checkup-prepay.js`, `patient-premium.js`) say Realtime Online, not BI-FAST. The sender's bank charges the interbank fee (the user saw about Rp10.000); QRIS has no patient fee. Other VA banks were not tested from another bank. Patient `20261210maybank1`.
- **Testing keys:** Get Payment Method on `passport.duitku.com` → `00` = key OK; `404 Merchant not found` = sandbox merchant code (DS37782) on production. Merchant code and API key are checked as a pair.
- **Never ask the user for a screenshot of `.env`** (one leaked the Anthropic and Telegram keys on 4 Dec; user chose not to rotate them).
- **Still open:** Boss's first small real payment test (order, live ledger row, mark-paid, closing line, refund); the "255K" home price format needs Duitku's OK first.
- **Signature V2:** see §57 (env `DUITKU_SIGNATURE_VERSION`, `DUITKU_CALLBACK_ACCEPT_V1`).

### 53. Isi Saldo Bebas (Free-Amount Saldo Top-Up, 5 December 2026)

Spec: `docs/superpowers/specs/2026-12-05-saldo-topup-design.md`. Plan: `docs/superpowers/plans/2026-12-05-saldo-topup.md`. Constants: `staff/backend/constants/saldoTopup.js`.

- **What:** a patient picks any amount (min Rp50.000, multiple of Rp1.000) at `/bayar-estimasi.html?isi=1`, pays by VA; the saldo credited is the chosen amount. It is a prepay order with `product_code = 'isi_saldo'` and an `item_snapshot` holding the credit; ledger category `isi_saldo`, label "Isi saldo" (never add it to `CONSULTATION_CATEGORIES`). Package prepay is unchanged.
- **Fee (user decision):** the Duitku fee (`totalFee` from Get Payment Method, read at checkout, never from the request) is added to the bill for top-up only and is **not refunded** when saldo is withdrawn; the withdrawal cost is borne by the clinic. Fee lookup failure → 503 "Biaya pembayaran belum dapat dihitung. Silakan coba lagi."
- **Cap:** live saldo (held included) + open top-ups of the current gateway mode ≤ Rp5.000.000. `createTopupOrder` locks `lockLiveBalances` then the `patients` row FOR UPDATE (serializes first-ever top-ups; patient merge locks in the opposite order, so a rare deadlock rolls one back).
- **Gate:** production needs `CHECKUP_TOPUP_LIVE=true` (separate from `CHECKUP_PREPAY_LIVE`). **Off since deploy** until Duitku confirms a free top-up product is allowed. While off, `/topup-checkout` → 403, `/topup-fees` → empty, and the Saldo Saya "Isi saldo" link is hidden (`/saldo` returns `topup_available`; user decision 5 Dec 2026). Turning it on is an env change + `pm2 reload ... --update-env`, no deploy.
- **Before enabling QRIS for top-up:** `/topup-fees` quotes fees at Rp50.000 and checkout re-reads the fee at the real amount. Fine for flat VA fees; a percentage fee would show a wrong breakdown — fix first.
- **Versions:** staff `v513`, patient `20261205isi1`.

### 54. Bayar Tagihan Klinik Privat dengan VA (5 December 2026)

Spec: `docs/superpowers/specs/2026-12-05-clinic-bill-va-design.md`. Plan: `docs/superpowers/plans/2026-12-05-clinic-bill-va.md`. Constants: `staff/backend/constants/clinicBillPay.js`.

- **Flow:** staff confirm (or approve changes on) a main bill → portal notification (type `'system'`; `patient_notifications.type` is an ENUM, never invent a type) → `/bayar-estimasi.html?tagihan=<mr_id>` → VA for **amount due = ceil(total) − usable live saldo** (no fee, clinic pays Duitku; 180 min; min Rp10.000) → callback credits live saldo category `tagihan` → `ClinicBillAutoPay.handlePaidOrder` marks the bill lunas with `markMainBillingPaid({requireFullSaldo:true})` and a system actor (no `activity_logs` row; the audit row is the record).
- **System path = cashier path:** it takes `acquireSundayClinicAccountingDateGuard` (closed day → money stays saldo + alert), retries once on `LOCK_BUSY` (5 s), broadcasts `billing_updated`. Any failure leaves the money as saldo and broadcasts `clinic_bill_autopay_failed` (staff toast, warning, no auto-dismiss) — never throws, never awaited inside the Duitku callback.
- **VA only (user decision 5 Dec 2026):** bills never offer or accept QRIS, even after QRIS is enabled for packages/top-up (`billPaymentMethodList()` filters `type === 'va'`; `createBillOrder` refuses other methods with `INVALID_METHOD`). Cash or the clinic's own QRIS at the cashier = normal cashier mark-paid; an open VA paid later lands in saldo with the `already_paid` alert.
- **One open VA per bill:** `createBillOrder` returns any pending unexpired bill order for that patient + `mr_id`, whatever method/amount; the portal hides "Ganti metode" for bill orders.
- **VA paid after the bill is already lunas** (`ALREADY_PAID`): `ClinicBillAutoPay` re-reads both paid times. Bill lunas at/after the VA (`billPaidByVa` in `constants/clinicBillPay.js`, 1 s rounding; server and MySQL are WIB) = the cashier already spent that saldo → no alert. Bill lunas before the VA (cash) → alert `kind: 'already_paid'`, toast "Pembayaran VA untuk <mr> diterima setelah tagihan lunas: Rp… masuk saldo pasien. Tawarkan pencairan saldo." Unknown times → "Periksa saldo pasien…". The cashier line and the portal use the same rule.
- **Gate:** production needs `CLINIC_BILL_PAY_LIVE=true`; optional pilot list `CLINIC_BILL_PAY_PATIENTS` (comma-separated patient ids; empty = everyone). **Open to all patients since 2026-12-10 02:45 WIB** (`CLINIC_BILL_PAY_PATIENTS` removed, backup `/root/backups/env-pre-bill-pay-all-20261210-024552`; pilot was P2026669 from 2026-12-07). See section 59. Turning on = env + `pm2 reload ... --update-env`, no deploy.
- **Patient routes:** `GET /api/patient/checkup-prepay/bill/:mrId`, `POST .../bill/:mrId/checkout` (whitelisted in `security/patientRouteAccess.js`; amount never read from the body).
- **Versions:** staff `v515`, patient `20261205tagihan1`.

### 55. Riwayat Kunjungan + Tagihan Tambahan dengan VA / Saldo (5 December 2026)

Spec: `docs/superpowers/specs/2026-12-05-visit-history-additional-bill-va-design.md`. Plan: `docs/superpowers/plans/2026-12-05-visit-history-additional-bill-va.md`. QA: `staff/backend/scripts/verify-additional-bill-va-isolated.js` (scratch DB on the VPS, 40 checks).

- **Why Riwayat Kunjungan was empty:** the page called the staff-only `/api/sunday-clinic/patient-visits/:id` (403 for patients). It now uses `GET /api/patient/visits` and `GET /api/patient/visits/:mrId/bill` (`services/PatientVisitHistory.js`, `routes/patient-visits.js`; patient id from the token only, other patients' visits → 404). Location labels: `constants/visitLocations.js`.
- **Bill detail:** main bill + confirmed/paid/cancelled additional bills with item prices; draft = "Tagihan sedang disiapkan". Each bill previews the full usable saldo (list, detail and VA page agree; whichever bill is paid first spends it). "VA" payment label only when `billPaidByVa`.
- **Confirm pop up:** confirming an additional bill sends a portal pop up + push ("Tagihan Tambahan Klinik Privat"), even while the VA gate is off (then "Silakan bayar di kasir.", link `/riwayat-kunjungan.html?mr=<mr>`).
- **Additional bill VA:** same order as §54 with snapshot `additional_billing_id`; every "same bill" check is `isSameClinicBill(order, mrId, additionalId)`. VA → saldo `tagihan` → `ClinicBillAutoPay` marks it paid with `markAdditionalBillingPaid({requireFullSaldo})`. Follows `CLINIC_BILL_PAY_LIVE` (still OFF). Portal: `/bayar-estimasi.html?tagihan=<mr>&tambahan=<id>`; routes `GET|POST /api/patient/checkup-prepay/bill/:mrId/additional/:id(/checkout)`.
- **One open bill VA per patient:** a second bill checkout returns 409 `BILL_VA_OPEN` "Selesaikan dulu pembayaran VA tagihan sebelumnya." (views say `va_reason 'other_bill_va_open'`). Open orders whose bill is already paid/cancelled do not block. `va_reason 'day_closed'` hides VA when the bill's accounting date is closed.
- **Cashier "Saldo pasien"** (live at deploy, no gate): fourth method for additional bills, whole bill or nothing, sends `expected_saldo_idr` (mismatch → 409 "Saldo pasien berubah. Muat ulang tagihan."). Cash/debit/transfer never touch saldo.
- **Ledger:** usage rows `source_type 'sc_additional_billing'`, `source_id '<additionalId>:<category>'`. Lock order: bill row → `lockLiveBalances` → refund hold (locking read) → ledger writes. Closing adds additional saldo into `saldo_paid_total` (capped at the bill total; fields absent when 0).
- **ENUM:** `sunday_clinic_additional_billings.payment_method` has `'saldo'` (migration `20261205_additional_billing_saldo.sql`). **Before rolling code back past this change**, `SELECT id FROM sunday_clinic_additional_billings WHERE payment_method='saldo'` must be empty or handled (older code does not know the method or the usage rows).
- **Bills with cents:** the cashier path spends floor(total) from saldo and collects the cents in cash; VA auto-lunas (main and additional) spends ceil(total), the amount the VA charged. Closing counts saldo at most the bill total, and "amount still due" never goes below 0, so the saldo the closing shows can be < Rp1 under the ledger. A return of such a bill gives back floor(amount) as saldo plus the cents in cash. No bill or price with cents existed in prod on 2026-12-05.
- **Deploy order used:** stage staff release → migration → ff-merge → `pm2 reload` (as root) → post verifier.
- **Versions:** staff `v519`, patient `20261205riwayat3`.

### 56. Booking Walk-in Klinik Privat (8 December 2026)

Spec: `docs/superpowers/specs/2026-12-07-walk-in-booking-design.md`. Plan: `docs/superpowers/plans/2026-12-07-walk-in-booking.md`. Constants: `staff/backend/services/WalkInBooking.js`.

- **What:** staff create a booking outside the slot grid from the Klinik Privat page (third card "Walk-in", button "+ Booking Walk-in"; permission `online_queue.write`), for today or any later date, no quota. It is the only way for staff to create a visit without the patient booking in the portal: walk-in → Periksa → DRD → bill.
- **Row shape:** `sunday_appointments` with `session NULL`, `slot_number NULL`, `booking_source='walk_in'`, `status='confirmed'`, `created_by_staff`. Use `isWalkIn(row)`; the label "Walk-in" comes only from `getSessionLabelFromSettings` / `WALK_IN_LABEL`. Any new reader of `sunday_appointments` must handle NULL session/slot (sort walk-ins last with `session IS NULL`, never print "Sesi null" / "Slot -").
- **API:** `POST /api/sunday-appointments/walk-in` (201; 409 when the patient already has a booking that date; 400 invalid date, checked before the closing guard); `GET /list?source=walk_in&from=YYYY-MM-DD`. Rows carry `is_walk_in` and `sessionLabel 'Walk-in'`.
- **Rules:** one active booking per patient per date in both directions (portal `/book` refuses a date that has a walk-in; re-activating a cancelled/no_show row via manual-confirm or status is refused with 409 "Pasien sudah memiliki booking aktif pada tanggal tersebut."). The portal one-upcoming-booking rule counts portal rows only. A patient cannot cancel a walk-in (403 "Booking walk-in hanya dapat dibatalkan oleh klinik."). A walk-in never gets `pending`/`pending_confirmation`, reminders, or the 14:00 expiry; bulk cancel of a date and payroll booking counts are portal only. Walk-ins queue after scheduled patients (`patients_ahead` from the server).
- **Portal:** shown as "Walk-in" on the home panel, Riwayat Kunjungan and Antrian, without time, slot or cancel button. The home panel shows the earliest upcoming active booking (`public/scripts/patient-shell/home-booking.js`). Android native app not updated.
- **Markup lives in JS:** the Walk-in card and modal are injected by `klinik-private.js` (`injectWalkInMarkup`) because `index-adminlte.html` has byte budgets (< 315000, `FrontendModularizationStage2Wave4`); `patient-menu-shell.js` has one too (< 176000, Wave5; 27 bytes left). Put new markup/helpers in modules, not in those two files.
- **Migrations (run before the code, as root):** `20261207_walk_in_bookings.sql`, then `20261207_walk_in_archive_procedure.sql` (the archive procedure carries the two new columns). **Before rolling code back past this change**, cancel or delete rows with `booking_source='walk_in'` (older code assumes non-null session/slot).
- **Lesson:** per-task reviews passed, but only the full unit suite compared with the base commit showed three broken older suites (size budgets, fetch counts, a mock answering a new query). Always run the full suite on base and head before deploying.
- **Versions:** staff `v529`, patient `20261207walkin2`.

### 57. Duitku Signature V2 (8 December 2026)

Spec: `docs/superpowers/specs/2026-12-08-duitku-signature-v2-design.md`. Code: `staff/backend/utils/duitku-payment.js`.

- **Formulas (docs.duitku.com/api/id, read 2026-12-08):** inquiry V2 = merchantCode + merchantOrderId + paymentAmount + email + paymentMethod, sent with `signatureVersion: '2'` (string); callback V2 = merchantCode + amount + merchantOrderId + reference + paymentCode + resultCode + publisherOrderId. Check Transaction and Get Payment Method have one formula (unchanged). All lowercase-hex HMAC-SHA256 with the API key, no separators. The callback is signed with the version of its own request and carries no version field.
- **Env switches (no deploy, `pm2 reload ... --update-env`):** `DUITKU_SIGNATURE_VERSION=2` sends V2 (anything else = V1, payload byte-identical to before). The verifier `callbackSignatureVersion(body)` (0/1/2) always accepts V2 and accepts V1 unless `DUITKU_CALLBACK_ACCEPT_V1=false`, which only works while sending V2.
- **Strict V2 rule:** `reference` non-empty and `resultCode` exactly two digits, or the callback is not V2. Without it, emptied V2 fields make the V2 text equal the V1 text, and a character shifted across the paymentCode/resultCode boundary of a success callback fakes a failure. **Residual:** a shift from the end of `reference` through paymentCode into resultCode (e.g. "I1"+"00" → "XI"+"10") still verifies when paymentCode ends in a digit. Closed on 10 Dec 2026 by the failure check below.
- **Failure callbacks are confirmed (10 December 2026, commit 602e2aaa8):** `handleGatewayCallback` never marks an order failed from the callback alone. A non-`00` callback on a pending order calls Check Transaction: Duitku failed (`02` etc.) → `failed` + `order_failed {resultCode, statusCode}`; still pending → order untouched, event `status_checked`, action `failure_not_confirmed` (200; the reconciler closes it later); paid → activated like a success callback, but only when Duitku states the amount and it equals the order (the callback amount is never used); Check Transaction error → 500 so Duitku retries. A non-`00` callback for an order that is no longer pending → `already_closed`, no Duitku call.
- **Why V1 was turned off:** V1 does not sign `resultCode`. Paid status always goes through Check Transaction, and since 602e2aaa8 failed status does too.
- **Logs:** route logs `Callback signature accepted {orderRef, signatureVersion}`; rejects log `has*` booleans for the four V2 fields (never values). The `callback_received` event stores `signatureVersion`.
- **Sandbox probe:** `node staff/backend/scripts/duitku-sandbox-signature-probe.js <root-only env file> listen --port N` / `inquiry --version 1|2|2num [--wrong-sig] --method <code> --amount <int> [--email x]`. Refuses anything but a `DS…` merchant on `https://sandbox.duitku.com`, never loads the app `.env`. Boss pays in the simulator; Claude never does.
- **Sandbox proof (8–9 Dec 2026, DS37782):** inquiries V1, V2 `'2'` and V2 numeric `2` all `00`; V2 sent with a V1 signature → 401 "Wrong signature" (sandbox honours `signatureVersion`). One paid VA callback (V2 numeric) verified as version 2: `amount` "10000", `reference`, `paymentCode` "I1", `resultCode` "00", `publisherOrderId` all filled. NOT proven: a V1-order callback and a QRIS callback (QRIS cannot be simulated in sandbox; the other VAs expired unpaid). The temporary nginx location was removed; `/root/duitku-sandbox.env` (600) kept for later probes.
- **Production V2 ON since 2026-12-09 17:18 WIB** (`DUITKU_SIGNATURE_VERSION=2`, backup `/root/backups/env-pre-duitku-v2-20261209-171825`; V1 callbacks still accepted). First real V2 payment: order 11, ATM Bersama (A1) Rp45.000, created 10 Dec 00:07:30 with `signatureVersion: 2`, callback accepted as version 2 (`resultCode` "00") at 00:11:06, paid 00:11:07, ledger row 6 (live, prepay, obstetri). QRIS V2 proven too: order 13, Nusapay QRIS (`SQ`) Rp45.000, created 00:24:24, callback version 2 at 00:24:39, paid, ledger row 8 (first real QRIS payment). Second real V2 payment: order 12, VA Maybank Rp45.000 from BCA via Realtime Online, callback version 2, ledger row 7.
- **Rollout DONE (10 December 2026 00:25 WIB):** `DUITKU_SIGNATURE_VERSION=2` + `DUITKU_CALLBACK_ACCEPT_V1=false` in the prod `.env` (backup `/root/backups/env-pre-duitku-reject-v1-20261210-002540`). Done early (user decision) because no order was pending and only V2 callbacks had been seen; the planned 72 h wait was only a safety margin. Check: a V1 callback with a valid production signature for a fake order → 400 "Invalid signature"; the same body signed V2 → version 2. The `resultCode` forgery gap is closed, including the residual field shift (failure check, 602e2aaa8). Rollback = remove `DUITKU_CALLBACK_ACCEPT_V1` (accept V1 again) and/or `DUITKU_SIGNATURE_VERSION`, then `pm2 reload ... --update-env`. A rejected genuine callback is still paid by the reconciler via Check Transaction within 10–30 min.

### 58. "Tarif" Wording (9 December 2026)

User decision: the whole `tindakan` master list (all categories: Administratif, Kontrasepsi, Laboratorium, Layanan, Tindakan Medis, Vaksinasi) is called **"Tarif"** in the UI, because "Tindakan" and "Layanan" are also category names.

- **Changed to Tarif:** prepay package editor; Private Clinic Planning picker + "Pilih Tarif" modal + its toasts; additional bill type (was "Pelayanan"); closing breakdown line; legacy cashier page and its PDF; patient `patient-billing.html` item type; patient cost-estimate copy ("Tarif" instead of "Layanan / pemeriksaan").
- **Kept as is (they mean a medical procedure or "action"):** the manual billing category option "Tindakan" next to Konsultasi/USG/Lab, "Tindakan Medis yang Direncanakan", DocBoard "Jenis tindakan", "Tindakan ini tidak dapat dibatalkan", patient copy "tagihan akhir mengikuti tindakan yang diberikan".
- **Kelola Tindakan is now "Tarif" (staff v532):** sidebar/mobile menu, page title "Kelola Tarif", form and table labels, quick action, compact-sidebar group "Obat & Tarif", Kelola Akses category/labels (`services` = "Tarif", also in `COORDINATOR_CATEGORIES`), price-list PDF "DAFTAR TARIF" (`Daftar_Tarif_<date>.pdf`).
- **Not renamed:** code names, element ids, API paths (`/api/tindakan`) and DB tables (`tindakan`); Finance Analysis "Top 10 Tindakan".
- **Versions:** staff `v532`, patient `20261209tarif1`.

### 59. Tagihan Klinik Privat di Portal Setelah Cetak Invoice (10 December 2026)

Spec: `docs/superpowers/specs/2026-12-10-clinic-bill-portal-after-invoice-design.md`. Plan: `docs/superpowers/plans/2026-12-10-clinic-bill-portal-after-invoice.md`. Guides: `docs/operations/pembayaran-tagihan-klinik-privat/`.

- **Visible to the patient only after the first invoice print:** `portal_shown_at` on both bill tables (migration `20261210_clinic_bill_portal_shown.sql`, run once before the code, never re-run: its backfill would expose bills confirmed but not printed). Rule in `constants/clinicBillPortal.js` (`portalVisibleSql`, `isPortalShown`): paid, or confirmed/cancelled with `portal_shown_at`. Unshown bills are 404 / "sedang disiapkan" for the patient.
- **Since staff v540 (10 Dec 2026) the bill is sent at CONFIRM** (main and additional: `portal_shown_at = COALESCE(portal_shown_at, NOW())` in the confirm UPDATE, notify after commit, response `portal_sent`). First print below stays only as the fallback for bills confirmed before v540.
- **Notification at first print (fallback):** the print handler sets `portal_shown_at` inside the print lock (`affectedRows === 1` = first) and notifies after commit, title only ("Tagihan Klinik Privat dr. Dibya" / "Tagihan Tambahan …", `message ''`, `push_body` = title), link `/riwayat-kunjungan.html?tagihan=<mr>[&tambahan=<id>]`. Response `portal_sent`. Approve-changes re-notifies only when already shown.
- **Patient choice:** modal `public/scripts/clinic-bill-modal.js` → Bayar → Virtual Account / QRIS / Bayar tunai di kasir. Cash = `POST /api/patient/checkup-prepay/bill/:mrId(/additional/:id)/cash` → `patient_cash_chosen_at` (first time kept; cleared by any new or reused online order for that bill). Cashier stays passive: mark-paid writes main `payment_method 'cash'`, auto-lunas writes `'online'`.
- **Staff card:** status line (paid > online pending > cash chosen > shown no choice > not shown; a cash choice NEWER than the open order wins, `cashChoiceWins`); open QRIS QR on the card and on a reprinted invoice only while pending + unexpired.
- **Cashier button follows the choice (v540, spec `docs/superpowers/specs/2026-12-10-cashier-bill-payment-choice-design.md`):** pure `billPaymentAction()` in `shared/billing.js`: no choice → disabled "Pilih pembayaran"; cash → "Tandai Lunas" + note "Tunai" / "Saldo" / "Saldo RpX + Tunai RpY"; open VA/QRIS → disabled "Menunggu pembayaran pasien" + "Virtual Account <bank>" / "QRIS". Link "Pasien mengganti pembayaran" → `POST /api/sunday-clinic/billing/:mrId(/additional/:id)/payment-choice` `{choice:'cash'}` (`billing.process_payment`, open accounting date, billing audit `payment_choice_cash`), confirm warns when a VA/QRIS is still open.
- **Server guard:** cashier mark-paid (main and additional) without `patient_cash_chosen_at` → 409 `CHOICE_REQUIRED`. The system path (`requireFullSaldo`, VA/QRIS/saldo auto-lunas) never checks it. A confirmed bill whose online payment landed in saldo (auto-lunas failed) needs the link first, then Tandai Lunas.
- **Patient pays with saldo:** portal modal "Bayar dengan saldo" when `va_reason === 'covered_by_saldo'` → `POST /api/patient/checkup-prepay/bill/:mrId(/additional/:id)/saldo` → `CheckupPrepayService.payBillWithSaldo` → `ClinicBillAutoPay.payWithSaldo` (actor "Sistem (Saldo)", guard, LOCK_BUSY retry, `billing_updated`). Main bill `payment_method 'saldo'`. Saldo short/changed → 409 "Saldo Anda berubah. Muat ulang tagihan."; closed day → 409 "…Silakan ke kasir."
- **History:** Riwayat Kunjungan shows `status_label` / `payment_label` ("Saldo Rp50.000 + Tunai Rp155.000", "Virtual Account BNI", "Dibayar di kasir" for old bills) and "Lihat Invoice" via `GET /api/patient/visits/:mrId(/additional/:id)/invoice` (read-only PDF, never writes invoice_url/printed_at, cached per bill + items + saldo + WIB day).
- **Guided tours:** `public/scripts/guided-tour.js` and `staff/public/scripts/shell/guided-tour.js` (same core, seen flag in localStorage, "Lihat panduan" replays).
- **Rollback:** pilot again = add `CLINIC_BILL_PAY_PATIENTS=P2026669` + `pm2 reload ... --update-env` (cash choice still works). Billing backup before migration: `/root/backups/billing-pre-portal-shown-20261210-024515.sql`.
- **Patient pop ups (fixed 10 Dec 2026):** `GET /api/patient-notifications/popup-pending` and `POST /:id/dismiss-popup` were missing from `security/patientRouteAccess.js`, so the global guard answered 403 and NO patient pop up ever showed (only the bell). `patientRouteAccess.test.js` now checks every route of `patient-notifications.js`. `popup-pending` shows only pop ups from the last 7 days, and auto-dismisses a bill pop up whose bill is no longer `confirmed` (paid, cancelled, gone).
- **Cashier card refreshes itself:** `CheckupPrepayService` broadcasts `billing_updated` (action `patient_payment_choice`) after `chooseCash`, `createBillOrder` and `createAdditionalBillOrder`; the Private Clinic billing page reloads the section.
- **Readability:** warning lines on the bill card use dark amber `#8a5300` (Bootstrap `.text-warning` is unreadable on white); additional bill status rows are 0.95rem, not `.small`. Portal headings never repeat their note ("Pembayaran berhasil" / "Tagihan lunas. Terima kasih.").
- **Live test 10 Dec 2026 (P2026669, DRD1780):** pop up at confirm, VA BNI (T01), QRIS (T02, T03) auto-lunas and the live card refresh all OK. Cash path also proven live: T04 (#31) chosen cash in the portal, staff Tandai Lunas, history "Tunai", patient invoice OK (18.04 WIB).
- **Versions:** staff `v535`, patient `20261210bayar1`; payment choice: staff `v540`, patient `20261210pilih1`; fixes: staff `v542`, patient `20261210judul1`.

### 60. Riwayat Kunjungan Cleanup (10 December 2026)

Spec: `docs/superpowers/specs/2026-12-10-portal-visits-cleanup-design.md`. Plan: `docs/superpowers/plans/2026-12-10-portal-visits-cleanup.md`.

- **Nightly no-show job** (`appointmentScheduler.js` `markPastBookingsNoShow`, cron `30 0 * * *` WIB): past `confirmed|pending` bookings with no `sunday_clinic_records` row (by `appointment_id`, or same patient + same `DATE(created_at)`) become `no_show`. No patient notification. Closing is unaffected (it joins on `appointment_id`). A staff re-activation of a past booking without a record is undone the next night.
- **First run (10 Dec 2026 19:25 WIB, user decision "Semua, dengan backup"):** 39 old bookings (Dec 2025 – Dec 2026, 38 real patients) changed `confirmed → no_show`. Backup table `backup_no_show_20261210` (id, patient_id, appointment_date, status, updated_at). Restore: `UPDATE sunday_appointments sa JOIN backup_no_show_20261210 b ON b.id = sa.id SET sa.status = b.status WHERE sa.status = 'no_show'`.
- **Attended bookings stay `confirmed`** (only payment sets `completed`). So the portal never infers attendance from booking status: "Jadwal Mendatang" = `VisitBookingRules.isUpcomingBooking` (status AND date >= today WIB, `public/scripts/visit-booking-rules.js`); "Riwayat Selesai" shows past bookings only when `no_show` ("Tidak hadir"); visits come from `/api/patient/visits`.
- **No dr. Dibya logos in `public/`** (`PatientPortalNoDibyaLogo.test.js`). Use `/images/pwa-icons/sw2v8-any-192x192.png` (icon), `/images/bg/sisiwanita.svg` (light background), `/images/swlogowhite.svg` (dark background). `VISIT_LOCATION_CONFIG.klinik_private.logo` is `null` (badge only). `routes/patient-documents.js` still falls back to `dibyablacklogo.svg` (no web page reads it).
- **One invoice per visit:** `GET /api/patient/visits/:mrId/invoice` (and the old `/additional/:id/invoice`) return one A5 PDF (`pdf-generator.generateVisitInvoice`): main + additional bills (portal-visible, cancelled left out), each with items, total, "Saldo dipakai" (saldo minus the VA/QRIS part), payment label; paid sections get a red **LUNAS** stamp (`drawPaidStamp`), unpaid "Belum dibayar"; "Total kunjungan" at the end. Read-only, cached per visit/bills/WIB day. The cashier `generateInvoice` also stamps a paid bill. Known gap: a single bill longer than one A5 page (~35+ items) can misplace its footer.
- **Riwayat Kunjungan page** is on the native shell (same as `saldo-saya.html`): hero "Kunjungan saya.", button "Booking"; the card is not tappable, one "Lihat Invoice", "Bayar tagihan" only while `visit.unpaid_bill` (from `listVisits`: main first, then lowest confirmed additional). Deep links `?tagihan=<mr>[&tambahan=<id>]` open the bill modal; `?mr=<mr>` scrolls to the card.
- **Beranda booking panel** (`patient-shell/home-booking.js` `pickHomeBooking`, and `pickUpcomingBooking` in `sisiwanita/index.html`): earliest booking with status confirmed/pending/pending_confirmation dated today or later, else `null` and the panel stays hidden. Never fall back to `bookings[0]` (that showed attended past bookings as "Booking Dikonfirmasi" with a cancel button).
- **No category tag** (Obstetri/Ginekologi/Promil) on Riwayat Kunjungan cards (user decision 11 Dec 2026).
- **Dokumen red counts (11 Dec 2026):** one module `public/scripts/patient-shell/doc-unread.js` (`GET /api/patient-documents/unread-counts` = published documents with `first_viewed_at IS NULL`) fills the bottom-nav "Dokumen" count AND a red count on each sheet item (Album USG = usg, Hasil Lab = lab, Resume Medis = resume_medis). Home imports it statically, `patient-tool-shell.js` (every other portal page) imports it dynamically; use the SAME `?v=` specifier everywhere or the page gets two module copies with separate counts. A document stops counting when the patient opens it (`POST /api/patient-documents/:id/view`). `sisiwanita/index.html` had an undefined `total` there, so its Dokumen badge never showed. Test: `PatientDocUnreadBadges.test.js`.
- **Notification tap (11 Dec 2026):** every patient notification list (home modal `notification-controller.js`, the modal on other pages `patient-tool-shell.js`, and `/notifikasi.html`) opens `notificationDestination(item)` from `public/scripts/patient-shell/notification-link.js` after marking it read: the item's own same-site `link` (other sites, `javascript:` and a bare `/patient-menu.html` are ignored), else a page by type (`new_usg`, `new_lab`, `question_reply`, `booking_*`, legacy `document` by title); nothing when the page is already open. Before this only chat and bill links opened. Use the same `?v=` specifier in all three places. Patient `20261211notif2`.
- **Beranda "Kunjungan terakhir" card (11 Dec 2026, user choice):** `public/scripts/patient-shell/home-visits.js` (`pickHomeVisit`: newest visit with `unpaid_bill`, else newest; hidden when none or on error) fills `#home-visit-panel` on `patient-menu.html` from `GET /api/patient/visits`, on start and when the app returns. Unpaid: amber "Tagihan belum dibayar" + "Bayar" to `/riwayat-kunjungan.html?tagihan=<mr>[&tambahan=<id>]`; else "Lihat" to `?mr=<mr>`; plus "Semua kunjungan". `updateHomeActionGap` anchors on the last shown of `#quick-status` / `#home-visit-panel`. Shell budget left about 210 bytes. Patient `20261211kunjungan1`.
- **Invoice design B (11 Dec 2026, user choice):** the cashier invoice (`generateInvoice`, was A6) and the patient visit invoice (`generateVisitInvoice`) are both **A5** in design B "Swiss minimal": green left strip, "Invoice." heading with a kicker, 3-column info grid, numbered sections with a status pill (LUNAS filled green / BELUM DIBAYAR outline / BATAL or DIBATALKAN red), "Total ..." with a large amount, footer `sisiwanita.id · note · page / pages` on every page. Drawing helpers live in `staff/backend/utils/invoice-layout.js` (`createInvoiceDoc`, `InvoiceLayout`); the old rotated red `drawPaidStamp` is gone. Mockups A/B/C: `docs/design/invoice-eropa-contoh*.pdf`.
- **Deploy check lag:** nginx has `open_file_cache_valid 60s` (with `open_file_cache_errors on`), so for up to ~60 s after the ff-merge a NEW file answers 404 and changed files are served old. Wait a minute before calling a live check failed.
- **Versions:** patient `20261210riwayat4`, then `20261210beranda1` (Beranda fix), `20261211kategori` (tag removed), `20261211dokumen1` (Dokumen counts), `20261211notif1` (Pengaturan Notifikasi count hidden at 0); no staff bump. Red counts never show 0 anywhere in the portal.

### 61. Pengumuman Staff on the Dashboard + publishing announcements (11 December 2026)

- **Dashboard card "Pengumuman Staff"** (user request: staff could not find staff announcements in the bell): `staff/public/scripts/shell/staff-announcements-card.js`, loaded from `shell/bootstrap.js`, injects a full-width card at the top of `#dashboard-page` (never edit `index-adminlte.html` for it: byte budget). Shows only the single newest active announcement by `created_at` (user decision; `GET /api/staff-announcements` orders by priority, the card re-sorts) with full text (`pre-wrap`, "Selengkapnya" over 150 px), hidden when none; refreshes on `staff-announcement:new` and every 5 min. Dates go through `window.DibyaDateTime` (`displayDateTimeContract.test.js` forbids `toLocaleString` with time options). Test: `StaffAnnouncementsDashboardCard.test.js`. Staff `v543`, one-item card `v544`.
- **Patient announcements push to every patient** (`POST /api/announcements`, active): one `patient_notifications` row per patient + push broadcast, not recallable. The push/notification body is the first 200 chars of `message`, and the Beranda shows `message` as plain text, so write patient announcements as plain text with a plain opening sentence of 200+ chars. Staff announcements render plain (`pre-wrap`) and do not push.
- **Published 11 Dec 2026 17:23 WIB (user request "terbitkan via server"):** patient #35 "Pembaruan Portal: Tagihan Lebih Cepat, Bisa Bayar dengan Saldo" (840 notifications, push 68 sent / 2 failed) and staff #5 "Perubahan Alur Kasir Klinik Privat (mulai 10 Desember)". QRIS from BCA mobile costs the patient nothing extra (user checked); the announcement tells BCA customers to use QRIS (VA BCA is disabled).
- **Every patient announcement is a pop up (17 Dec 2026, user request):** `sendAnnouncementToAllPatients` writes `popup_on_open = 1`, so it shows once on the next Beranda open (only within the 7-day pop up window) plus the push. The notification text is cut at 200 characters with `…`; the pop up has "Baca selengkapnya" (dismisses, then `/info-terbaru.html`). Published #36 "Pengingat Klinik Lewat WhatsApp" (861 pop ups, push 68 sent / 0 failed). Patient `20261217pop1`.

### 62. Monitoring Kehamilan Detail Cards (12 December 2026)

Spec: `docs/superpowers/specs/2026-12-12-pregnancy-tracker-details-design.md`. Plan: `docs/superpowers/plans/2026-12-12-pregnancy-tracker-details.md`.

- **Where:** `public/pregnancy-tracker.html` and, since `20261212lab2` (user request "lengkapi"), also the Beranda tracker (`mountTrackerDetails` appended inside `#pregnancy-home-section`, no hero/title). Originally only `public/pregnancy-tracker.html` (section `#tracker-details`, module `public/scripts/pregnancy-tracker-details.js`), loaded only when the tracker came from the server. Beranda and the "Foto USG Terakhir" card are unchanged.
- **API:** `GET /api/patient/pregnancy-tracker/details` and `PUT /api/patient/pregnancy-tracker/pre-weight` `{weight_kg}` (accepts "55,5"; 30–200 kg) in `routes/patient-pregnancy-tracker.js`, whitelisted in `security/patientRouteAccess.js`. Service `services/PregnancyTrackerDetails.js`, rules `services/PregnancyTrackerDetailsRules.js`.
- **Dating = the tracker's:** reference HPHT = `hpl − 280` when HPL exists, else `hpht` (user decision; never HPHT-first, or the ring and the cards disagree). Visits = linked to the ongoing pregnancy, plus unlinked obstetri visits on/after that HPHT; only finalized/amended records; `medical_records` is always filtered by `patient_id` too (an `mr_id` is not unique per patient).
- **USG count is an enum:** `single` → "Tunggal", `multiple` → "Kembar", `not_visible` → "—" (user decision: never show "embrio belum terlihat" in the portal). `count` never makes a USG "latest" (the `single` radio is checked by default).
- **Pre-pregnancy weight** is entered by the patient (`pregnancies.pre_pregnancy_weight_kg/_at`, migration `20261212_pregnancy_pre_weight.sql`). The clinic never saves it.
- **Cards 4 (timeline) and 9 (tanda bahaya) are hidden** behind `APPROVED_STATIC_CONTENT = false` until dr. Dibya approves the texts. Skrining kelainan kongenital = 21–26 minggu.
- **"Hasil Lab Terakhir" card** (in the tracker itself, so Beranda + tracker page): newest published `lab_result` document of ANY date (user decision, not only this pregnancy), title + date + "Baru", links to `/hasil-lab.html`; hidden when none or on error. `loadLatestLab` / `fillLabCard` in `pregnancy-tracker-view.js`.
- **Versions:** patient `20261212hamil2`, lab card `20261212lab1`, Beranda details `20261212lab2`. Since `20261212lab3` the Beranda "Kunjungan terakhir" card is hidden while the tracker is shown (`body.pregnancy-home-rich`), except when it carries an unpaid bill (`.warning`), so the Bayar button stays. Since `20261212kolom1` (user choice A) the detail cards are a 2-column grid: Kontrol + Riwayat and Berat & tensi + Hasil USG side by side (`pair()` adds `pt-d-half`; a card without its partner takes the full width), chart and yoga full width; detail-card text uses the tracker theme sizes (10px labels, 12px text, 17px display values, `--ink`/`--muted`; the input stays 16px).

### 63. Siapkan Kunjungan (Patient Pre-Anamnesa) + AI Booking Category (12 December 2026)

Spec: `docs/superpowers/specs/2026-12-12-patient-pre-anamnesa-design.md`. Plan: `docs/superpowers/plans/2026-12-12-patient-pre-anamnesa.md`.

- **What:** before a Klinik Privat visit the patient answers her complaint, follow-up and (new patients only) baseline questions (HPHT: always for gyn, and for obstetri whenever there is no ongoing `pregnancies` row, returning patients included, R19) on `public/siapkan-kunjungan.html?booking=<id>` (`scripts/siapkan-kunjungan.js`, `styles/siapkan-kunjungan.css`), one question per screen, saved as a draft on every change, then "Kirim". Staff see the answers as the "Jawaban pasien" panel above the anamnesa form of obstetri, gyn_repro and gyn_special (`staff/public/scripts/sunday-clinic/components/shared/patient-answers-panel.js`): "Pakai" / "Pakai semua" fill EMPTY fields only, a different value shows "Berbeda dengan isian … Ganti", nothing is saved until staff press the existing "Simpan" (save payload unchanged). The module never writes `medical_records` or `pregnancies`; the ERM forms got no new field.
- **Rules/catalog:** `constants/preAnamnesaCatalog.js` (complaints per category, baseline, `DANGER_ADVISORY`, `STORY_MAX` 10.000), `services/PreAnamnesaRules.js` (sanitize, buildQuestions, missing, dangerFlags, buildProposal), `PreAnamnesaKnown.js` (earlier data, current visit excluded), `PreAnamnesaService.js`. snake_case answer keys; the "since when" key is `sejak` (`sejak_gerak` for gerakan janin). No "Lewati", no "Masih sama?": every question has a real way-out ("Tidak ada" / "Tidak tahu" / "Lupa").
- **API (patient, no-store, whitelisted):** `GET /api/patient/pre-anamnesa/pending`, `GET|PUT /api/patient/pre-anamnesa/:appointmentId` (PUT = full-state replace: complaints, answers, story), `POST /:appointmentId/submit` (400 `INCOMPLETE` with `missing`). An edit after "Kirim" keeps status `submitted` but the data carry `complete` (`missing.length === 0`): when false the page opens at the first missing question, the Beranda line says "Lanjutkan (x dari y)" and the staff panel shows "Diubah pasien setelah dikirim, belum lengkap". Staff: record data carries `preAnamnesa`; `POST /api/sunday-clinic/pre-anamnesa/:id/reviewed` on first "Pakai"; the queue list carries flags.
- **Lock (fail open):** Beranda and every tool-shell page open the form while the earliest CONFIRMED portal booking has no submitted form and no clinic record (`scripts/patient-shell/pre-anamnesa-lock.js`). User decision 12 Dec 2026: mandatory only after attendance is confirmed; "Datang" in the popup opens the form at once (event `attendance-confirmed`). Never lock earlier: the lock would hide the confirmation popup and the booking would expire at 14:00. Never locked: the form itself, `bayar-estimasi`, `riwayat-kunjungan`, `saldo-saya`, login pages, `patient-intake`, walk-ins. `booking-klinik.html` IS locked (R16). A draft does not lift it; only "Kirim". The form has "Tidak jadi datang? Batalkan booking". Read-only "Jawaban Anda sudah dibaca klinik." once staff press Periksa.
- **Beranda / booking / reminder:** Beranda line `scripts/patient-shell/home-pre-anamnesa.js`, booking success card, reminder cron 18:05 WIB the day before (`appointmentScheduler.js`, type `'system'`, once, portal bookings only).
- **Danger answers** (⚠ in the catalog) show the advisory "Segera ke IGD…" before continuing; staff see them first in amber in the panel (`danger: [{key,label,answer}]`). No automatic staff alert (user decision).
- **AI booking category (spec 5.6, user decision B):** booking step 3 sends only the complaint text (+ clarifying answers) to `POST /api/patient/booking-category/classify` (`services/BookingCategoryClassifier.js`, Haiku, structured output, only confidence `tinggi` accepted, fixed questions `hamil` / `promil`, deterministic finish incl. "Belum tahu → Kehamilan", 8 s timeout, 20 calls/patient/hour). The page hides the category cards only when `GET /api/patient/booking-category/status` says `ai:true` (R17); off/error/timeout = today's cards. No new booking column; log never holds the complaint.
- **Gates (all OFF at deploy):** `PRE_ANAMNESA_LIVE=true` turns the module on, `PRE_ANAMNESA_PATIENTS` (comma-separated ids, empty = everyone) limits it; `BOOKING_CATEGORY_AI_LIVE=true` + `ANTHROPIC_API_KEY` for the classifier, `BOOKING_CATEGORY_AI_MODEL` (default `claude-haiku-5-5`). Env + `pm2 reload ... --update-env`, no deploy.
- **Before turning on:** dr. Dibya approves the complaint lists, danger answers + advisory text, the clarifying questions and the "Belum tahu → Kehamilan" rule; check that the privacy notice covers sending complaints to Anthropic; one live Haiku smoke test (structured output) before `BOOKING_CATEGORY_AI_LIVE=true`.
- **Deploy order:** stage staff release `v553` → run migration `20261212_patient_pre_anamnesa.sql` (table `patient_pre_anamnesa`, one row per booking) BEFORE the ff-merge → ff-merge → `pm2 reload` backend → post verifier.
- **Versions:** patient `20261212anamn1` (replaced both `20261212lab1` and `20261212antrian1`), staff `v553`, then `v554` (keluhan summary not repeated, booking complaint `-` hidden).
- **Complaint moved into the form (user decision 12 Dec 2026, staff `v555`, patient `20261212anamn3`):** booking step 3 has only the category cards for EVERY patient (`COMPLAINT_AT_BOOKING = false` in `booking-klinik.html`, patient `20261212anamn4`), and with the gate open the form opens as a pop up after booking (same page in a same-origin iframe, `&popup=1`). A patient without the form gives no complaint at all. The booking stores `-`; submit (and later edits) copy the form's complaint to `sunday_appointments.chief_complaint` (`syncBookingComplaint`), never over a typed one. The AI category is skipped: it read the booking complaint. Moving it into the form is a separate decision.
- **Own words = keluhan utama (user decision 12 Dec 2026, patient `20261212anamn5`):** "Lainnya" text (up to 10.000 chars) and, when "Ceritakan dengan kata-kata sendiri" is picked, the story go into the `keluhan_utama` proposal and the booking list. A story added at the end without picking it stays a separate block with "Masukkan ke keluhan utama".
- **Complaint "Kontrol pasca operasi" (user request 12 Dec 2026, gyn_special only, backend-only):** `pasca_operasi` asks jenis, waktu and keluhan; NO danger marks on any answer (user decision: no IGD advice, no amber line for staff). "Pasca operasi" is also an example text of the Ginekologi category in booking and the staff panel (staff `v556`).
- **Answers are saved automatically, no panel (user decision 12 Dec 2026, staff `v557`; replaces every "Jawaban pasien" / "Pakai" / `reviewed` rule above):** pressing "Periksa" (`start-clinic-record`) runs `services/PreAnamnesaRecorder.js`, which saves a SENT form as the visit's anamnesa (`doctor_name` = `sistem berdasarkan pilihan pasien`, revision actor `system-pre-anamnesa`). The form shows "Dicatat oleh sistem berdasarkan pilihan pasien <sent date> <time>" until staff press "Simpan", then the staff name.
  - Never writes over an existing anamnesa and never blocks the visit. Only a category change rewrites it, and only while the system is still its last author.
  - Data of earlier visits is included; HPHT/HPL follow the USG; an HPHT older than 45 weeks stays empty with a note "perlu dicek". Danger answers, "pasien lupa" HPHT and extra answers go into Riwayat kehamilan saat ini (obstetri) or Catatan (gyn); the added story goes under keluhan utama.
  - Obstetri also does what "Simpan" does: adds the reported earlier pregnancies as external rows (SC/vakum/forceps with indication "Menurut pasien, indikasi belum diisi"), runs `resolveFromVisit` (so this CAN start a pregnancy) and fills G/P/A. "Lengkapi kehamilan sebelumnya" and the automatic diagnosis still come only from a staff save.
  - A draft that was never sent is not used. QA on a scratch DB: `scripts/verify-pre-anamnesa-recorder-isolated.js`.
- **Patient version after the confirm rule:** `20261212anamn2`.
- **OPEN TO ALL PATIENTS since 12 Dec 2026 10:56 WIB (user decision):** `PRE_ANAMNESA_PATIENTS` removed from the prod `.env` (backup `/root/backups/env-pre-anamnesa-all-20261212-105603`). Rollback = add `PRE_ANAMNESA_PATIENTS=P2026669` (pilot) or set `PRE_ANAMNESA_LIVE=false`, then `pm2 reload ... --update-env`. The AI gate stays OFF. dr. Dibya's approval of the complaint lists, danger texts and the menopause question was not recorded at that time.
- **Pilot since 12 Dec 2026 09:32 WIB:** `PRE_ANAMNESA_LIVE=true` with `PRE_ANAMNESA_PATIENTS=P2026669` (Test Pasien only); tested end to end on DRD1781. The Klinik Privat list shows only the nearest practice date per weekday, so a booking for next week appears after that day's closing.

### 64. Queue Reminder Is the Only Visit Reminder (12 December 2026)

- **User decision:** the clinic has no WhatsApp number. The old WhatsApp booking reminders (H-1 and 2-hour: service, cron script, endpoints, root cron line) were deleted. Do not bring them back.
- **"Antrian Anda Sudah Dekat"** (`processQueueReminderNotifications` in `services/sunday-clinic/queue.js`) goes to every patient with a portal booking today, default 3 patients ahead (`DEFAULT_THRESHOLD_AHEAD` in `routes/patient-notifications.js`; was 2 until 30 Dec 2026, when every saved 2 became 3 by `20261230_queue_reminder_default_3.sql`, backup table `backup_queue_reminder_20261230`; user decision). A patient without a `patient_queue_reminder_settings` row gets the defaults; only an explicit off excludes her. Once per day + session + slot.
- **Gates:** only while the live queue is open (`is_queue_visible`) and from 60 minutes before the patient's own session starts. It runs on queue status changes. Walk-ins get none.
- **Known limit:** an absent patient who stays `menunggu` still counts as ahead (same as `antrian.html`).
- **Booking copy:** "Mohon datang berdasarkan antrian online: datanglah saat tersisa 3 antrian sebelum giliran Anda."

### 65. Estimasi Biaya: Terbitkan ke Portal (12 December 2026)

- **Button "Terbitkan ke Portal"** on the staff page Estimasi Biaya → `POST /api/estimasi-biaya/publish` `{updated_at}` (`cost_estimates.publish`, doctor only by default). Logic in `services/EstimasiBiayaPublish.js`, shared with the CLI `scripts/publish-cost-estimate.js`.
- It publishes the SAVED draft, never the request body. 409 when the saved draft is not the version on screen; 400 naming the incomplete trimesters. The published row in `settings` is overwritten (no history); the publish is in the activity log.
- `GET|PUT /api/estimasi-biaya/draft` also return `publication {published_at, up_to_date}`. Prices always come from the master lists, so a price change reaches patients without publishing; items, quantities and repeats need a publish.
- Browser test: `tests/browser/estimasi-biaya-publish.cjs` (local Edge/Chrome). `estimasi-biaya-smoke.cjs` is outdated (patient summary selector).
- **"Pakai satuan master"** (v559) appears on a medicine whose unit differs from the master (templates carry the recipe unit, e.g. tablet, while the master says pcs). It changes the unit only, never the quantity.
- **Versions:** staff `v558`, then `v559`.

### 66. Periksa by the Doctor Starts the Examination (12 December 2026)

- **User request:** one click. "Periksa" in the Klinik Privat list by a dokter/superadmin account sets the visit to `diperiksa` and starts the stopwatch (`services/DoctorExamStart.js`, called by `start-clinic-record`). Other staff only open the record, as before.
- Only for a booking dated today (WIB) and only from `menunggu` / `anamnesa`; a later status is never changed. Otherwise the "Periksa Pasien" button inside the DRD stays available.
- The queue status cannot go back, so a wrong "Periksa" by the doctor marks that patient as being examined.
- **Next patient from inside a DRD (staff v560):** in "Antrian Hari Ini" a doctor's click starts the next patient too (`utils/next-patient.js`, `patient-history-sidebar.js` `startNextPatient`), but only when the patient on screen is `selesai_periksa` / `lunas`. With a DRD: status, then open; without one: `window.klinikPrivate.startVisit` (booking category, modal only when it is empty). Otherwise the click only opens the patient, as before.
- `selesai_periksa` is set only by a successful "Generate Resume AI" (user confirmed the resume is made before moving on).

### 67. Live Queue: Estimated Call Time (12 December 2026)

Spec: `docs/superpowers/specs/2026-12-12-queue-estimated-call-time-design.md`. Plan: `docs/superpowers/plans/2026-12-12-queue-estimated-call-time.md`.

- **What:** a waiting row (`menunggu` / `anamnesa`) of the patient live queue shows "Perkiraan dipanggil HH.MM" instead of its fixed slot time. Rows being examined or finished keep the slot time. `antrian.html` and the staff preview use `public/scripts/patient-queue-view.js`; the Beranda panel has its own renderer in `patient-menu-shell.js` and shows `± HH.MM`.
- **Rules** (pure, `services/QueueCallEstimate.js`; user decision after the duration study, replaces "latest 5 durations + gap" and the 7-minute first patient): cycle per patient = (10 x 14 + sum of today's start-to-start minutes) / (10 + their count), each sample at most 45 min. Base 14 min, weight 10 patients. Patient being examined: next call = max(now, her start + cycle). Never earlier than now or the session start; an estimate inside the session break moves to the break end. Absent patients still take their place.
- **Why:** 933 visits (38 practice days): exam mean 10.4 min, but start to start mean 16 (median 13); day means differ by only 1.6 min and consecutive exams are not correlated, so a short window of today is noise. Even the best rule misses by about 24 min for a patient 5 places ahead. Base 14 (not 16) on purpose: an unbiased time has 4 in 10 patients called before the shown time.
- **Fetal anomaly scan +5 minutes (user decision 13 Dec 2026):** a waiting or examined patient who will probably get the scan takes cycle + 5 min (`isScreeningLikely`): ongoing pregnancy 18 to 23 weeks today, or a booking complaint matching skrining/screening/kelainan/anomali without pap smear/IVA. Data: scan visits 16.2 min vs about 9.5; USG 4D is not longer than 2D; consultation/counselling +9 min but unknown before the exam. Both queue queries select `pregnancy_hpht` (subquery on `pregnancies`); it and `chief_complaint` never reach the public payload.
- **Complaint option (13 Dec 2026, user request, backend-only):** obstetri complaint `usg_skrining` "Ingin USG skrining kelainan janin" in `preAnamnesaCatalog.js` (no follow-up questions). Its sentence is copied to the booking complaint and must keep the word "skrining": that is what the queue estimate reads.
- **Tarif name:** tindakan id 7 (S07) is "USG Kelainan Janin (21-26 minggu)" since 13 Dec 2026 (was 18-23; DB only). Code finds it by the prefix "usg kelainan janin" (`planning-helpers.js`). Staff USG form labels still say 18-23.
- **Data:** `sunday_clinic_records.exam_finished_at` (migration `20261212_queue_exam_finished_at.sql`, run BEFORE the code: the queue queries select the column). `updateQueueStatus` stamps it on `selesai_periksa` only, and only when `exam_started_at` exists. The estimate no longer reads it (kept for later analysis; before 12 Dec use the resume `created_at` as the finish time).
- **Live reload (13 Dec 2026):** `updateQueueStatus` also sends `queue:changed` `{type, date}` (no patient data) to the socket room `authenticated`; the staff-only `queue:updated` keeps `mrId`. `public/scripts/queue-live-signal.js` (`window.onQueueChanged(fn)`, one polling-only socket, client from `/socket.io/socket.io.js`, 0.2 to 1 s random wait, skipped while the tab is hidden) reloads `antrian.html` and the Beranda panel (subscribed only once the panel is shown; `globalThis.onQueueChanged?.()` because `PatientHomeQueue.test.js` runs the function without `window`). The 30 s / 15 s refresh stays as the fallback. One request costs about 2 ms on the server. New bookings and cancellations send no signal.
- **Payload:** `GET /api/sunday-clinic/queue/public` and the staff preview add `estimated_call_time` per row and `estimate_basis {cycle_minutes, samples}`. Computed per request (depends on now), never stored in `queueTodayCache`; exam times of other patients are never sent.
- **Known limit:** accuracy depends on when the examination start is recorded ("Periksa"); 21% of calls skip the slot order, so the next patient by slot is called about 21 min after the estimate on average.
- **Versions:** patient `20261213live1` (was `20261212antre1`); no staff bump.

### 68. Resume Medis: Screening Display and Cycle Regularity (12 December 2026)

- **Bug:** the staff resume view (`formatResumeWithColumns` in `components/shared/resume-medis.js`) hid everything after the congenital screening (diagnosis, therapy, plan) when no conclusion was ticked, because it waited for a "Kesimpulan:" line. The first line that is not a bullet now ends the screening. The saved resume and the patient portal were always complete.
- **Bug:** `siklus_teratur` is saved as "Ya"/"Tidak"; `generateMedicalResume` compared with "ya", so every regular cycle was printed "Tidak Teratur". Resumes generated before this fix keep the wrong line until they are generated again.
- **Trimester 2 measurements in a screening resume:** BPD, AC, FL, HC, DJJ and EFW are taken from the trimester 2 tab unless its date differs from the screening date. Sizes are printed in **minggu** (the form's unit: gestational age); before 12 Dec 2026 every resume printed them as "cm".
- Test: `ResumeMedisScreening.test.js`. **Versions:** staff `v561`.

### 69. Bulk Upload USG: Certain Names Only, No Duplicate Photos (12 December 2026)

- **Why:** 12 photos had gone to a patient with a similar name (a one-word folder name matched a last name, while a patient with nearly that first name came the same day), and a repeated upload had stored 104 copies. Both were repaired by hand; backups are in `/root/backups/usg-move-20261212-205409.sql` and `usg-dedupe-20261212-205609.sql`.
- **Matching** (`matchFolderName` in `UsgBulkUploadMatchingService.js`): automatic only when certain. Two or more exact words: the only best match. One word: exact first name AND no other patient of that day with a similar name. Everything else is `multiple_matches` with a `reason`, and staff choose (similar names first, then all patients of that day). The bot never uploads such a folder.
- **Two folders, one patient:** both folders wait for staff. The page asks for confirmation; `/execute` answers 409 unless `allowSharedPatient=true`.
- **Same photo:** SHA-256 against the visit's existing photos of the same `file_size`, and inside the upload. Copies are not stored; a folder with only copies is `skipped` ("Semua foto sudah ada"), without a notification. An old photo that cannot be read never blocks the upload.
- **Limit:** only Bulk Upload checks content. The USG inbox and manual uploads do not.
- Test: `UsgBulkUploadSafety.test.js`. **Versions:** staff `v562`.

### 70. R2 File Routes Need a Login (13 December 2026)

- **Why:** `/api/usg-photos/file/*`, `/api/lab-results/file/*` and `/api/r2/*` served ANY key of the private R2 bucket without a login (USG photos, and invoices with guessable names).
- **Rule:** a route that reads R2 by a key from the request must check the caller AND the folder (`isKeyInFolders` in `utils/r2-file-scope.js`). USG route: staff, `usg-photos/` and `usg/`. Lab route: staff, `lab-results/`. `/api/r2/` has no login (image tags), so only `profile-photos`, `home-photos`, `birth-photos`; never add a medical or billing folder to `PUBLIC_FOLDERS`.
- **Staff pages:** an `<img>`/`<a>` cannot send the token. Use `imageAttributes(url)`, `linkAttributes(url)` or `showImage(img, url)` from `staff/public/scripts/protected-media.js`; never put these addresses straight into `src`/`href`.
- **Patient portal:** unchanged, it gets signed URLs from `/api/patient-documents/my-documents`.
- Test: `R2FileRouteAccess.test.js`. **Versions:** staff `v563`.

### 71. Birth Signals: Ask, Never Close (13 December 2026)

Spec: `docs/superpowers/specs/2026-12-13-birth-signals-design.md`. Plan: `docs/superpowers/plans/2026-12-13-birth-signals.md`.

- **User decision (approach B):** signs that a patient has delivered while her pregnancy is still `ongoing` raise a question; a person confirms. **No sign may ever close a pregnancy.** "Masih hamil" (dokter/bidan) sets `report_snoozed_until` = today + 7 days and hides every sign, portal included.
- **Signs** (`services/BirthSignals.js`, pure; only from 140 days after HPHT): planned SC date passed, HPL passed (portal from day 1, watch list from day 15), postnatal words in the newest visit, complaint `pasca_salin`. An operation counts as SC only by `constants/caesareanOperation.js`. `services/BirthSignalService.js` reads the data; `services/SurgeryScheduleLink.js` matches a schedule to a patient.
- **Where it asks:** a line on the newest visit of any category (`components/shared/birth-signal-line.js`, re-checked after every section save through `apiClient.onSectionSaved`), the top rows of "Riwayat perlu dicek" (`GET /api/pregnancies/needs-review`, rows with `can_close`), and the portal report prompt (also for a passed SC).
- **"Sudah Lahir" records the facts:** form `staff/public/scripts/shared/birth-form.js` (`window.BirthForm`): date (never prefilled with today), method, indication, place, babies. `POST /api/patients/:id/mark-delivered` needs `ended_on` and `delivery_method`, 20-45 weeks; an old page without them gets 400 with a reload hint. Optional `pregnancy_id`: 409 when it is not the ongoing row, so an outdated page cannot record a second birth. The main Kelola Pasien list still sends none.
- **After a save without an answer** the form keeps Simpan disabled (`unknownResult`): a second send could add a card or a pregnancy.
- **G/P/A after a history change (staff `v566`):** the open obstetri form follows the history and counts as edited (a refresh from another device cannot draw the old values over it). Until that visit's anamnesa is saved it stays marked (`shared/unsaved-history.js`, sessionStorage, per tab), and every opening applies the history again, also after a section switch or page reload. `runAfterSave` clears the mark; "Batal" on the riwayat question clears it too. Staff must still press Simpan.
- **Portal complaint "Kontrol setelah melahirkan" (`pasca_salin`, obstetri):** HPHT is not asked, the recorder leaves HPHT/HPL/usia kehamilan empty and keeps `pasca_salin: true` in the anamnesa (it must survive staff saves, or the USG prefill puts them back). With an ongoing pregnancy the form opens the birth report (`PregnancyReportPrompt.openFor`).
- **Known limits:** a second twin's facts are dropped when her birth is attached to an existing row (use "Ubah").
- **Versions:** staff `v566` (`v565` first release), patient `20261213lahir1`. No migration.

### 72. Staff "Antrian Online" Shows the Portal Page Itself (13 December 2026)

- **User rule:** the staff preview is always a copy of the patient portal. The staff page frames `/antrian.html?staff_preview=1`; never rebuild its markup in the staff panel. A change to `antrian.html` reaches staff without a staff version bump.
- `public/scripts/queue-staff-preview.js` must stay the FIRST script of `antrian.html`: only in that frame it replaces browser storage with an empty one (no patient session, tracking, push or reminder), blocks links, and takes the masked queue by `postMessage` from the staff page (dokterdibya.com frames sisiwanita.id, so the staff origins are listed in the file).
- `antrian-online.js` creates the frame once; a refresh replaces only the buttons and sends new data. While the portal is hidden, staff also see "Antrian belum dibuka".
- **Queue notes:** "Tunggu dengan nyaman, tidak perlu datang terlalu awal" above the list in `antrian.html`, one line in the Beranda panel. Never promise "no waiting".
- **Desktop (staff `v573`):** from 992 px the frame fills the whole work area below the navbar; smaller screens keep the phone size. CSS in `staff-shell.css`, where the 80% page zoom needs `125vh` instead of `100vh`.
- Test: `StaffQueuePortalPreview.test.js`. **Versions:** staff `v567`.
- **Beranda queue panel (patient `20261213antre2`):** logic in `patient-queue-view.js` (`homeProgress`, `renderHomeQueueHtml`), not in the shell (byte budget). Four boxes from the patient being examined, her own box ("Anda") always included, and the line "N pasien lagi sebelum Anda · perkiraan dipanggil HH.MM". N counts every unfinished patient of the day before her, earlier sessions included; since 13 Dec 2026 the "Antrian Anda Sudah Dekat" reminder (`queue.js`) and `antrian.html` (`countAhead`) use the same count. An absent patient left on `menunggu` in an earlier session therefore also delays the reminder of later sessions. The "Datang saat tersisa 3 antrian" line hides once she is present.

### 73. Twins in the USG Form, Resume and Diagnosis (13 December 2026)

- **Bug:** "Simpan USG" (`saveUSGExam` in `sunday-clinic/main.js`) never sent the fields of Janin A / Janin B, so twin measurements were lost, and `generateMedicalResume` did not read them. Twin records saved before v568 have only the count; the measurements must be entered again.
- **Data:** `trimester_1.embryos` and `trimester_2|3.fetuses` = `{a, b}`, only when the count is `multiple`. Since v570 `saveUSGExam` uses the form's `collectTrimester1Data/2/3`, so a new field is added only in `usg-obstetri.js`.
- **Resume:** "Jumlah Janin: Kembar", then a block per fetus (`twinLines`). With twin measurements, the hidden single-fetus fields are not printed. A screening resume takes the twins from trimester 2 of the same scan.
- **Diagnosis:** the number of fetuses comes from the open tab (screening = trimester 2), because the form pre-selects "Tunggal" on the other tabs. Twins: `G/H/H` and "Janin A Letak Kepala, Janin B Letak Sungsang".
- **Known limit:** two fetuses only. The portal tracker and the Medify summary do not read the separate measurements.
- **Congenital screening of twins (14 December 2026):** the screening tab has "Jumlah Janin"; "Multipel" shows one checklist per fetus (`screening.fetus_count`, `screening.fetuses.{a,b}`, fields `scr_a_*` / `scr_b_*`), each with its own sex and conclusion. The items are listed once in `SCREENING_GROUPS` (`usg-obstetri.js`); `saveUSGExam` uses `collectScreeningData()`. A new screening opens as twins when trimester 2 says "Multipel".
- **Screening resume:** "Skrining Janin A:" / "Skrining Janin B:" (`screeningChecklist` in `medical-records.js`), "Belum dinilai" for an empty one, then the trimester 2 measurements per fetus. The staff resume view restarts its two columns on those headings.
- Test: `TwinPregnancyResume.test.js`. **Versions:** staff `v568` (measurements), `v569` (screening), `v570` (below).
- **Pilih semua (v570):** ticks the 20 findings of its own checklist, never the conclusion; it is not saved.
- **Plasenta & ketuban (v570):** twins have `chorionicity` (`dichorion|monochorion`) and `amnionicity` (`diamnion|monoamnion`) on trimester 1-3, printed as "Jenis Kembar". `amniotic_fluid` = `adequate` (Cukup) | `low` (Kurang) | `afi`; the number in `afi` is saved only for `afi`. A screening resume prints placenta and fluid of the same trimester 2 scan. The portal tile "Air ketuban" shows "Cukup", "Kurang" or the AFI number in cm (patient `20261214ketuban1`).

### 74. Resume Medis Uses the Data and Words of the Forms (14 December 2026)

- **User rule:** every resume takes its data and its terms from the source form (example: the lie is "Membujur / Melintang / Oblique", never "Longitudinal").
- `generateMedicalResume` (`routes/medical-records.js`) takes obstetric words from `constants/usgLabels.js` (also used by the Medify USG summary) and gynaecology words from `GYN_LABELS`. `tests/unit/ResumeMatchesForms.test.js` reads the labels from the form sources: a new or renamed option fails there until the resume prints it.
- **Was missing before:** Pemeriksaan Ginekologi, most of the gyn anamnesa (cycle, dysmenorrhoea, diseases, cervical screening, KB, notes), gyn USG details (follicles, mass type, echo, septa, wall, endometrium Tebal/Tidak teratur/Cairan), KB history, USG date, next visit.
- A `-` counts as empty. A BMI category is never invented. The age comes from the birth date. A screening suspicion is printed even when "Tidak ditemukan kelainan" is ticked too.
- **Kept on purpose:** "Kembar" for the form's "Multipel" (the user's word); spelling corrected for "kearah" and "echogenocity". The automatic diagnosis still says "Letak Sungsang" (user decision).
- A saved resume keeps its old text until it is generated again. Backend only, no staff version bump.
- **Diagnosis Utama keeps its lines (staff `v571`):** the form joined them on opening, and "Simpan Diagnosis" stored the joined text. Test: `DiagnosisFormLines.test.js`.

### 75. The Screening Tab Holds the Trimester 2 Measurements (14 December 2026)

- **User rule:** the resume reads only the tab that was saved. Saved on Skrining Kongenital = only `usg.screening`; saved on Trimester 2 = only `usg.trimester_2`.
- The screening tab has every trimester 2 field ABOVE its checklist, single and twins (`renderSecondTrimesterFields(prefix, tab)` and `collectSecondTrimester(prefix)` serve both `t2` and `scr`). A new trimester 2 field is added once, there. Twins: `screening.fetuses.{a,b}` = measurements + checklist of that fetus.
- The resume prints the measurements first, then "Hasil Skrining Kelainan Kongenital". The sex is asked and printed once, with the measurements.
- **Older records** (no `bpd` key in `screening`) still take the measurements from trimester 2 of the same scan date: `services/ScreeningTab.js`, `screeningValues` in `usg-obstetri.js`, and the diagnosis generator. This replaces "a screening resume takes the twins from trimester 2" (sections 68, 73).
- Also read from the screening tab now: automatic diagnosis (presentation comes from the saved tab), HPL of the pregnancy (`PregnancyUsgDating.js`), portal tracker, Medify summary, "Baca dari Foto".
- Test: `ScreeningHoldsTrimester2.test.js`. **Versions:** staff `v572`.

### 76. WhatsApp Notices and Expiry at Clinic Start (15 December 2026)

Spec: `docs/superpowers/specs/2026-12-15-whatsapp-patient-notifications-design.md`. Plan: `docs/superpowers/plans/2026-12-15-whatsapp-patient-notifications.md`.

- **Expiry at clinic start:** an unconfirmed booking expires when the clinic start of its date passes (`services/ClinicStartTime.js`: earliest start among the booking sessions of that weekday, fallback 14:00). Job runs every minute in `appointmentScheduler.js`, reason `Tidak konfirmasi kehadiran sebelum klinik mulai` (the two older reason strings stay recognised). "Datang" is refused after the start. A same-day booking made after the start is created `confirmed` directly (`services/ClinicStartBookingRules.js`). Policy version `20261215-confirmation-v2` (`public/scripts/clinic-booking-policy.js`); the date-list cutoff hour is unchanged.
- **WhatsApp is not for chat:** one Cloud API number. Exactly three personal notices: `tagihan_terbit`, `jadwal_batal` (cancel-date only), `konfirmasi_hadir` (18:00 the day before). Plus announcements when staff tick "Kirim juga ke WhatsApp" (title only). Not sent: queue reminder, new document, expired booking. Write "Sisiwanita" in WhatsApp texts.
- **Gate:** `services/PatientWhatsAppNotifier.js` (consent `patients.wa_consent`, pilot list, purposes, daily limit). Sender `services/WhatsAppTemplateSender.js` (one row per purpose + ref, retry once on 429/5xx). Broadcast `services/WhatsAppBroadcast.js`: message rows first, broadcast row last; sends 08:00-20:00 WIB; daily limit minus the personal reserve; a queued row is counted by its send time; stops on title change, deactivate or delete.
- **Consent:** asked at booking, in the profile and on Beranda (`public/scripts/wa-consent.js`, API `GET|PUT /api/patient/whatsapp-consent`). Never pre-ticked, never asked in demo sessions. STOP / BERHENTI / UNSUBSCRIBE clears consent and opts the number out; since 19 Dec 2026 a patient's reply text is stored for staff to read (section 90); one automatic answer per 24 h.
- **Switches (all OFF at deploy):** `WA_NOTIFY_LIVE` personal notices on; `WA_NOTIFY_PATIENTS` pilot ids (empty = everyone who agreed, also limits announcements); `WA_NOTIFY_PURPOSES` limits which notices are on; `WA_ANNOUNCE_LIVE` announcement tick; `WA_DAILY_RECIPIENT_LIMIT` (250); `WA_DAILY_PERSONAL_RESERVE` (100); `WA_PRICE_MARKETING_IDR` (586). The `WHATSAPP_CLOUD_*` values (token, phone number id, app secret, verify token) are set only by the user on the VPS, never in chat, never logged. Change = env + `pm2 reload ... --update-env`.
- **Deploy order:** stage staff release `v574` -> run `20261215_whatsapp_patient_notifications.sql` (scratch DB first, twice) BEFORE the ff-merge -> ff-merge -> reload backend. The four templates must be approved in WhatsApp Manager and the webhook subscribed to `messages` before `WA_NOTIFY_LIVE`. The expiry part is live at once.
- **Before turning on:** check how many backend processes run (the per-minute announcement budget is per process); run the broadcast queue SQL once on a scratch DB; pilot with `WA_NOTIFY_PATIENTS=P2026669`, trigger each notice once, check the phone and `wa_messages`, then one test announcement.
- **Rollback note:** before rolling code back past this change, `SELECT COUNT(*) FROM wa_messages WHERE status = 'queued'` must be 0 (older code does not know the status). Bookings created `confirmed` after the clinic start stay valid.
- **Replaces section 64 for one notice only:** `konfirmasi_hadir` is the one WhatsApp booking notice; every other "no WhatsApp reminders" rule of section 64 stays. Keep `WA_REMINDER_*` flags off (`janji_h1`, `kontrol_h3` have no consent check); the old 07:00 `janji_belum_konfirmasi` job is removed.
- **Old unconfirmed bookings:** rows of a past date (WIB) are cancelled with the same reason but without a notice (the first run after deploy closes all old ones silently; one info line with the count). Only today's rows get "Jadwal Hangus". If the clinic start cannot be read, today's rows wait for the next minute.
- **Brake for a running announcement send:** `WA_ANNOUNCE_LIVE=false` or deactivating the announcement. The pilot list is checked at queue time only.
- **Account-level failures** (HTTP 401/403/429/5xx, no answer, listed Meta codes in `ACCOUNT_LEVEL_META_ERROR_CODES`, list unverified against Meta's reference) put the row back to `queued` and pause the tick; a per-recipient failure stays `failed`.
- **Crash during a send:** a row left `claimed` is never re-sent (the notice is lost, not doubled).
- **Stopped broadcasts:** leftover `queued` rows make the rollback check non-zero; set them to `failed` by hand if needed.
- **Not verified yet:** the staff and portal UI were not exercised in a browser; nothing was sent to Meta.
- **Versions:** staff `v574`, patient `20261215wa1`.
- **Meta account (17 December 2026):** app SisiWanita `964203123080637` (business portfolio "SisiWanita" `1894736555230680`, NOT "Dokter Dibya"), WABA `1886027469199010`, phone number id `1536514392876963` (`WHATSAPP_CLOUD_PHONE_NUMBER_ID` must be this id, never the phone number). Four templates APPROVED; display name "Sisiwanita"; limit 250 recipients/day; business verification not passed yet (health_status LIMITED).
- **Pilot live since 17 Dec 2026 15:09 WIB (user decision):** `WA_NOTIFY_LIVE=true`, `WA_NOTIFY_PATIENTS=P2026510` (Alicia, the user's own number; consent source `staff_test`). All three real flows delivered: the 18:00 job (`runKonfirmasiHadir`), cancel-date on an empty future date, and bill confirm (DRD1834, bill cancelled afterwards). Open to all = remove `WA_NOTIFY_PATIENTS` + `pm2 reload ... --update-env`.
- **OPEN TO ALL consenting patients since 17 Dec 2026 18:14 WIB (user decision):** `WA_NOTIFY_PATIENTS` removed (backup `/root/backups/env-pre-wa-open-all-20261217-181410`). STOP reply proven: opt-out row + consent 0 at once, no auto reply by design. Rollback = add `WA_NOTIFY_PATIENTS=P2026510` or `WA_NOTIFY_LIVE=false`, then `pm2 reload ... --update-env`.

### 77. Stok Opname (16 December 2026)

Spec: `docs/superpowers/specs/2026-12-16-stock-opname-poli-box-design.md` (Bagian 1; Bagian 2 Kotak Poli Melinda is not built). Plan: `docs/superpowers/plans/2026-12-16-stock-opname-bagian-1.md`. QA: `staff/backend/scripts/verify-stock-opname-isolated.js` (scratch DB on the VPS).

- **What:** staff count drugs without seeing the system number (menu "Stok Opname", permission `stock_opname.count`, delegable in Kelola Akses; the doctor may count any session). Differences become adjustment requests (`source 'opname'`) in Audit Obat → Persetujuan; only the doctor's approval changes stock, through the existing ledger path. Opname code never writes `obat.stock`, `obat_batches` or `stock_movements`.
- **Sessions** (`stock_opname_sessions`, `stock_opname_items`, migration `20261216_stock_opname.sql`): `spot` (12 drugs: 4 risk + 8 random; weekly, created Monday 00:05, opens 06:00 on a random day Mon–Sat, deadline end of the next day, then `missed`), `full` (all active drugs, doctor sets the deadline, must be in the future), `doctor` (secret check, default 5), recount (one drug). Constants: `constants/stockOpname.js`. Cron: `services/StockOpnameScheduler.js`.
- **Blind count:** no staff response holds system stock, a difference, cost or the bill snapshot; staff submit answers only `{ success: true }`; the staff menu dot source is `status = 'open'` only. Never add a field or a signal that tells a counter whether the count matched.
- **Delta, not absolute:** a count stores `system_qty_at_count` and `anchor_movement_id` under the obat row lock (no plain read before that lock in `saveItemCount`); the request is `counted − system_qty_at_count`, so a sale between count and approval stays right.
- **Newest count wins (by `counted_at`, tie → higher item id):** submit rejects earlier pending opname requests of the same drug ('Sistem', "Digantikan hitungan sesi #N"); an item creates no request when a later count of that drug sits in a submitted/closed session (also when that later count had no difference or was rejected); approval is refused with 409 `NEWER_COUNT_PENDING` while a later count sits in an open session. Manual requests are never touched.
- **"Kirim"** is not posted while a count is unsaved or its save failed. Pasting "2,5" is refused, never turned into 25.
- **Doctor side** (Audit Obat tabs "Opname", "Kartu Stok"; routes `/api/drug-audit/opname/*`, `/stock-card/:obatId`, `/adjustment-requests/:id/recount`): yellow "Kemungkinan belum ditagih lunas" = shortage ≤ confirmed-unpaid Private Clinic bills (14 days) + draft sales at count time (warning only); "Ada pengajuan lain untuk obat ini"; "Hitung ulang" rejects the request and opens a one-drug session.
- **Baseline:** a closed full session can be set as baseline. Expected stock = `system_qty_at_count` + movements after the item's anchor (never `counted_qty`: the approved difference is itself a movement). No baseline → `expected_stock` null, as before.
- **New adjustment reasons:** `dipakai_poli_melinda` (decrease only) and `dipinjam_melinda` (both directions).
- **Sidebar:** `nav-stock-opname` and `#content-stock-opname` are injected by `scripts/shell/stock-opname-nav.js` (index-adminlte.html byte budget); it re-inserts the item after the compact sidebar rebuilds the nav. The count module `pages/stock-opname-page.js` is loaded only through the feature loader (one instance); never import it statically.
- **Deploy order:** stage staff release → migration → ff-merge → reload backend. **Before rolling code back past this change**, decide all pending opname requests and make sure no request uses the two new reasons (older code does not know them and does not close sessions).
- **Known limits:** a full/doctor session with at least one counted item cannot be cancelled or closed until every item is counted; no automatic weekly session if the backend is down Monday 00:05 (use "Cek acak sekarang").
- **Versions:** staff `v576`, then `v577` (page title + doctor hint "Buka Audit Obat" on the count page). Scratch-DB run on the VPS: 30/30 checks (16 Dec 2026).
- **Permission row:** `stock_opname.count` is added by `20261216_stock_opname_permission.sql`. A new delegable permission in `accessControlCatalog.js` always needs an `INSERT IGNORE INTO permissions` migration, or saving a template in Kelola Akses fails with "Katalog izin belum sinkron dengan database."

- **Difference values use the selling price (user decision 18 Dec 2026):** every Rupiah value of a stock difference in Audit Obat (Persetujuan, session list and detail, baseline "temuan awal") is quantity x `obat.price` (`StockLedgerService.differenceUnitValue`; purchase cost only when a drug has no selling price). The ledger still books batches and movements at purchase cost (`effectiveUnitCost`). A baseline value saved before this change keeps its old number. Test: `AuditDifferenceValue.test.js`.

- **Movements after the count (staff v595):** a sale written down after the count for goods that had already left the shelf is already inside the difference, so approving subtracts it twice (18 Dec 2026: Vit B12 counted 179, system 209, sale of 30 recorded the next day). The request list returns `out_after_count`, `in_after_count` (movements with id above the item's `anchor_movement_id`), `stock_if_approved` and `stock_matches_count`; the Persetujuan card shows `afterCountWarning(r)` (`drug-audit-opname.js`) and both Setuju paths repeat it in the confirm. It only warns, it never blocks. It only warns; the button below settles it. Test: `AuditAfterCountWarning.test.js`.

- **"Penjualan ini terjadi sebelum hitungan" (staff v596, user decision 18 Dec 2026):** button on a card that has the after-count warning; `POST /api/drug-audit/adjustment-requests/:id/late-movements` (`reconcileLateMovements`, same accounts as Setuju). The approver states that the movements after the count had left the shelf before it. The item's baseline moves to now (`system_qty_at_count` = stock, `anchor_movement_id` = newest movement) and the difference becomes counted - stock. Zero left: closed with status `rejected` and a `decision_note` starting "Klop setelah mutasi dicatat" (the page shows the badge "Klop"), no stock movement, session closing as usual. Otherwise the request stays pending with the new `quantity_delta` and the statement appended to `reason_note`. Never automatic: the system only knows when a sale was written down, not when the goods left the shelf. Lock order: request, obat row, count item. Test: `AuditLateMovements.test.js`; scratch DB 52 checks.

### 78. Order Obat: Empty Stock and Ordered Drafts (16 December 2026)

- **Why:** on 16 Dec 2026 the recommendation put 27 of 50 drugs under "Periksa manual" (20 because stock differs from the batch total), 8 of them with zero stock; an order already sent was recommended again.
- **Empty stock with usage is "Segera"** even when the data needs a manual check (`OrderRecommendationService.forSupplier`); the row says "Data perlu dicek" and "Pilih segera" never selects such a row in bulk.
- **Draft status `ordered`** (migration `20261216_order_draft_ordered.sql`, `ordered_at`): "Tandai sudah dipesan" (`POST /api/inventory/order-drafts/:id/ordered`), then "Barang sudah diterima" (`.../received`, archives the draft). Both need `inventory.purchase`. Neither writes stock: goods are still entered on the purchase page.
- **On order is subtracted:** quantities of `ordered` drafts not older than 30 days lower `recommended_quantity`; nothing left to order = priority `ordered` ("Sudah dipesan"). An older ordered draft is ignored with a warning. The on-order quantity is part of the analysis fingerprint.
- **Opname does not repair a stock/batch mismatch:** an approved adjustment changes stock and batches by the same delta, and an increase creates a batch without expiry date. The 20 mismatched drugs need a separate batch repair (not built).
- **Before rolling code back past this change**, no `order_drafts` row may have status `ordered` (older code refuses the status in the list and never counts it).
- **Versions:** staff `v579` (v578 was taken by another session the same minute).

### 79. Rapikan Batch (16 December 2026)

Spec: `docs/superpowers/specs/2026-12-16-batch-repair-design.md`. Plan: `docs/superpowers/plans/2026-12-16-batch-repair.md`. QA: `staff/backend/scripts/verify-stock-opname-isolated.js` (42 checks on a scratch DB, 16 Dec 2026).

- **Why:** 20 of 50 drugs had stock different from the batch total (12 with batches above stock, 8 below). An opname approval alone does not repair that.
- **Counter (blind):** a count card has "Rincian per kedaluwarsa" (quantity + month, "Tidak ada tanggal", optional batch number, max 10 rows). Rows must add up to the number the counter typed. The only new staff fields are `expiry_split` and `needs_expiry_split` (yes/no). Never build a staff screen that makes a total equal the system stock.
- **Doctor:** Audit Obat tab "Rapikan Batch" (`services/BatchRepairService.js`, `/api/drug-audit/batch-repair`). "Terapkan" sets the batches to the split; it never writes `obat.stock`, never adds a stock movement, never deletes a batch; before/after goes to `batch_repair_log`.
- **Terapkan is refused** when the count is not the newest sent count, its difference is pending or rejected, a newer count is open, stock came in after the count, or stock no longer equals count minus what went out. Sales after the count are taken from the earliest expiry.
- **Batch reuse:** a split row reuses a batch of the same expiry MONTH: typed batch number match, then batches with stock (oldest first), then the newest empty one; otherwise a new batch at the current unit cost. A kept batch that gets more than it was bought with has `quantity_purchased` raised (patient returns check it).
- **A count of 0 without a split** is also a candidate: Terapkan empties the leftover batches (only possible while stock is 0).
- **Increases fill the gap first:** an approved increase (any source) creates no batch for the part that only closes "batch total above stock"; that part is a movement with `batch_id NULL`. The gap uses the SUM of all batches, negative ones included.
- **Migration** `20261217_batch_repair.sql` before the code. Older code ignores the new tables.
- **Versions:** staff `v580`.

### 80. Stok Opname Shelf Photos (17 December 2026)

Spec: `docs/superpowers/specs/2026-12-17-stock-opname-photos-design.md`. Plan: `docs/superpowers/plans/2026-12-17-stock-opname-photos.md`. QA: `staff/backend/scripts/verify-stock-opname-isolated.js` (50 checks on a scratch DB).

- **Rule:** a count of a drug cannot be saved without 1 to 3 shelf photos, in every session kind and also for "Tidak ditemukan" (400 "Foto rak wajib sebelum menyimpan hitungan."). Photos are locked once the session is sent; the last photo of a counted item cannot be removed.
- **Server writes the final picture:** `StockOpnamePhotoService.compressPhoto` writes WebP, long side at most 1280 px, quality 70, no metadata (upload max 15 MB, JPEG/PNG/WebP, memory only). The upload is never stored or logged.
- **The phone shrinks first (user decision 17 Dec 2026, replaces "phone uploads the original"):** `staff/public/scripts/shrink-photo.js` (`shrinkPhoto`: JPEG, long side 1600 px, quality 0.8; any failure or a result that is not smaller sends the file as it is). Why: on the first evening originals took 20-117 s per photo to send while the server needed under 1 s, and many uploads were cut at the 120 s limit. Test: `ShrinkPhoto.test.js`. Staff `v592`.
- **Storage:** R2 folder `stock-opname-photos/`, rows in `stock_opname_item_photos` (migration `20261217_stock_opname_photos.sql`). File routes need a login: staff `GET /api/stock-opname/photos/:id/file` (only while the session is open and visible to staff), doctor under `/api/drug-audit`. Never add the folder to a public list. Responses are `private, max-age=86400, immutable`.
- **Blind count:** staff get only `photos: [{id, uploaded_at}]`.
- **Doctor:** thumbnails with upload time in Audit Obat (Persetujuan, session detail, Rapikan Batch).
- **Retention 6 months, no exception** (user decision): daily job 03:20 WIB (`purgeExpiredPhotos`), file first, then row. A request still undecided after 6 months loses its photos.
- **Removing a photo** deletes the R2 object before the row, so a storage failure leaves the row for the retention job.
- **Before rolling code back past this change:** nothing to clean; older code ignores the table (photos stay in R2 until removed by hand).
- **Versions:** staff `v581`.

### 81. Operational & Finance Manager Role (17 December 2026)

Spec: `docs/superpowers/specs/2026-12-17-finance-manager-role-design.md`. Test: `FinanceManagerRole.test.js`.

- **Role `finance_manager` (id 27, `ROLE_IDS.FINANCE_MANAGER`)**, shown as "Operational & Finance Manager". Full access, not a doctor. It counts only together with `users.is_superadmin = 1` (`isFinanceManager`); Kelola Akses cannot set the flag and refuses role 27 as a job label.
- **Three helpers, never a bare `role_id === ROLE_IDS.DOKTER`:** `isProtectedAccount` (doctor or finance manager: Audit Obat, closing, payroll, demo portal, prescription templates), `isClinicalDoctor` (start an examination, doctor badge in patient chat), `isSuperadminRole`/`is_superadmin` (everything else). Page side: `isProtectedAccountUser`, `isClinicalDoctorUser`, `isFinanceManagerUser` in `role-constants.js`.
- **Clinical acts closed to the finance manager:** "Periksa" does not start the examination, closing a pregnancy, answering Tanya Dokter (token role is `finance_manager`, not `dokter`), surgery actions on the board. She can still open and edit medical records.
- **Doctor lists** read `users.role = 'dokter'`; the payroll staff list leaves out roles 1 and 27.
- **Titles** are `user_access_policies.job_label`: Feby Kumalasari = "Operational & Finance Manager", dr. Dibya = "Director" (his role stays `dokter`).
- **Migration** `20261217_finance_manager_role.sql` (role + menu rows) before the code; the account switch is one-off SQL on the server. A session opened before the switch keeps its old role until the next login.
- **Before rolling code back past this change**, set the account back to `role_id = 1`, `role = 'dokter'` (older code refuses role 27 on Audit Obat, closing and payroll).
- **Versions:** staff `v582`.

### 82. Tambah Stok: Expiry Required, Duplicate Warning, Several Batches (17 December 2026)

- **One save = one batch** (`POST /api/inventory/purchase` always inserts one `obat_batches` row; there is no multi-line invoice). A delivery with three expiry dates of one drug is three saves.
- **Expiry date is required** (`services/PurchaseEntryRules.js` `expiryProblem`): a calendar date 2000-2100, or the explicit choice "Tidak ada tanggal" (`no_expiry: true`). Otherwise 400 "Tanggal kedaluwarsa harus diisi, atau centang "Tidak ada tanggal"."
- **Same batch twice:** same drug + batch number + purchase date already recorded → 409 `DUPLICATE_BATCH`; the form asks "Batch ini sudah pernah dicatat pada tanggal pembelian yang sama. Simpan lagi?" and resends with `confirm_duplicate: true`. The check runs outside the insert transaction (two saves in the same instant can both pass).
- **"Simpan & tambah batch lain"** keeps drug, supplier, invoice, purchase date and price; clears quantity, batch number and expiry.
- The checkbox and the second button are injected by `legacy/patient-tools.js` (`setupPurchaseStockExtras`), not in `index-adminlte.html` (byte budget).
- A wrong expiry date can still only be corrected through stock opname + Rapikan Batch.
- **Versions:** staff `v583`.

### 83. Staff Card Text Sizes Follow the Mobile Theme (17 December 2026)

User confirmed with "berhasil" after the "Pengumuman Staff" card text was shrunk.

- **Why it looked too big:** the card used `rem` sizes (~16px) while the mobile staff theme uses 11-13px (`mobile-responsive.css`: `.table` 11px).
- **Rule:** text inside a staff card injected by JS uses px sizes that match the theme, never `rem`: title 14px, body 13px (line-height 1.5), meta 11px, badge 10px, link button 12px.
- File: `staff/public/scripts/shell/staff-announcements-card.js`. **Versions:** staff `v584`.

### 84. Sediaan Obat (17 December 2026)

Spec: `docs/superpowers/specs/2026-12-17-obat-sediaan-design.md`. Test: `ObatUnits.test.js`.

- **Sediaan = `obat.unit` = what is counted as ONE stock** (not the purchase pack). Changing it is only a label; it never changes stock numbers. Diane-35 is `box` (stock and price are per box of 21).
- **Fixed list** (`constants/obatUnits.js`, same list in `kelola-obat.js`): tablet, kaplet, kapsul, sachet, strip, botol, tube, ampul, vial, kolf, ovula, suppositoria, patch, syringe, box, unit (fallback). `pcs` is no longer valid.
- Kelola Obat form has a required "Sediaan" select (before: every save forced `pcs`). API: `unit` optional; outside the list → 400; POST without unit = `unit`; PUT without unit keeps the stored one.
- Migration `20261217_obat_sediaan.sql` filled all 52 active drugs (user-checked) and the inactive ones whose name states the form; the rest became `unit`. Column default is `unit`.
- **Kelola Obat table (v587):** columns Sediaan, Diskon, HNA+PPN. Harga Beli is the net price paid, PPN included (user confirmed, 17 Dec 2026), so HNA+PPN = Harga Beli / (1 − discount %); no discount = Harga Beli; a non-% discount shows "-".
- **Categories (v588):** only "Obat" and "Alkes" (`OBAT_CATEGORIES`); "Obat-obatan" and "Ampul & Vial" were merged into "Obat" by `20261217_obat_kategori.sql` (`obat.category` is an ENUM: widen, update, narrow; a plain UPDATE fails with "Data truncated"). The API refuses other names (400). The old "Obat & Alkes" billing page maps Obat to drugs, so injections there now also ask for cara pakai.
- **Sort (v589):** click a column header (Nama, Kategori, Supplier, Sediaan, Harga Jual, Diskon, HNA+PPN, Stok) to sort both tables; click again to reverse; empty values stay at the bottom. Not remembered after reload.
- **Price columns and HET (v590):** price columns are HNA+PPN, Diskon, Harga Beli, Harga Jual, HET (user order). `obat.het` (migration `20261217_obat_het.sql`, nullable) = Harga Eceran Tertinggi per sediaan, reference only (never changes the selling price or bills); a PUT without `het` keeps the stored value. Branded drugs have no public HET on the web. User decision 17 Dec 2026: HET holds the lowest online pharmacy price per sediaan found that day (36 active drugs; 16 left empty because product or strength was unclear). Replace with the price on the pack or the distributor list when known.
- **Prices from the Urfi MEL chat (17 Dec 2026):** 19 drugs got cost/discount from the chat; first values of the 6 conflicting ones are in table `backup_obat_harga_20261217`, full table backup `/root/backups/obat-pre-hna-chat-20261217.sql`. A direct DB price change needs a backend reload (the obat list is cached 30 min in memory).
- **Versions:** staff `v586`, table `v587`, categories `v588`, sort `v589`, price columns + HET `v590`.

### 85. Portal Problem Detection (17 December 2026)

Spec: `docs/superpowers/specs/2026-12-17-portal-problem-detection-design.md`. Plan: `docs/superpowers/plans/2026-12-17-portal-problem-detection-stage1-2.md`. QA: `staff/backend/scripts/verify-portal-health-isolated.js` (scratch DB on the VPS).

- **Why:** silent portal failures were found months late. Three causes: the guard refuses the address (403), the page reads data the server does not send, a page error. Stages 1 and 2 (built) cover the first; stages 3 to 5 (page errors, weekly pulse, daily robot) are designed, not built.
- **Recorder** `services/PortalHealth.js`: the patient access blocker in `server.js` counts, for patient tokens only, `refused` / `refused_other` (route not allowed; "other" = not from a portal page), `not_found` (no route matched), `server_error` (500+, not 503), `ok`. Counted in memory, written to `portal_health_daily` once a minute, 90 days kept. No patient data: the key is method + path with every segment that has a digit, `@` or `%` replaced by `:id`. Never `await` it and never let it throw into a request.
- **Alerts** `services/PortalHealthAlerts.js` (Telegram): a `refused` key the first time it is ever seen; `server_error` / `not_found` at 3 a day; once per key per day; at most 10 a day; summary 07:00 WIB. Only with `PORTAL_HEALTH_ALERTS=true` + `PORTAL_ALERT_TELEGRAM_BOT_TOKEN` + `PORTAL_ALERT_TELEGRAM_CHAT_ID` (set by the user on the VPS). Recording is always on.
- **CLI:** `node scripts/portal-health.js show [--days N] [--ok]`, `node scripts/portal-health.js telegram-test`.
- **Test** `PortalApiAddresses.test.js`: every `/api/…` address a page under `public/` calls must be allowed by `security/patientRouteAccess.js`, or be listed with a reason in `tests/fixtures/portal-api-exceptions.js` (`public`, `prefix`, `unused page`, `known bug`). A new patient route: add the rule to `patientRouteAccess.js`, never an exception.
- **Known bugs found by the test, all fixed 17 Dec 2026:** `complete-birthdate.html` (guard now allows `POST /api/patients/update-birthdate`); `feedback.html` no longer loads the staff login module; Gallery Kenangan, its two subscription pages and `identitas-awal.html` were deleted (user decision; identitas-awal saved 3 of its 13 fields and sent no token). The Midtrans route `/api/subscriptions` stays on the server, unreachable for patients (no guard rule); the pages are in git history. Test: `PortalLeftoverPages.test.js`. None of these pages had a visit in the 14 days of nginx logs except gallery/subscription (2 each).
- **Tanya Dokter patient reply (fixed 17 Dec 2026):** the page had a reply box since 30 Jan 2026 but the server never had the route (0 patient replies in 91). Now `POST /api/patient-questions/:id/reply` `{message}` (own thread, not closed, max 2000 chars, text only); an `answered` thread goes back to `open` so staff see "Menunggu Jawaban". No notification is sent; staff see the sidebar red dot. Test: `TanyaPatientReply.test.js`. Never create a test question through the API on production: `TANYA_WA_NOTIFY_ENABLED=true` sends a WhatsApp to the doctor.
- **Tanya Dokter ask rule (user decision 17 Dec 2026):** only a thread with status `open` (waiting for the doctor) blocks a new question; an `answered` thread does not (before: any thread not `closed` blocked, and no thread was ever closed, so 87 patients could never ask again). The weekly quota is unchanged. A patient reply reopens the thread, so it blocks until answered. Test: `TanyaCanAsk.test.js`.
- **Migration** `20261218_portal_health.sql` before the code. Without the table the recorder logs one warning and drops the counts. Rollback: older code ignores the table.

### 86. Estimasi Biaya Portal: Published Version Follows the Masters (17 December 2026)

- **Why it broke (5-17 Dec 2026, no total for any patient):** `GET /api/patient/estimasi-biaya` validates the published snapshot (`settings.pregnancy_cost_estimate_published_v2`) against the LIVE `obat` and `tindakan` rows on every request. A deactivated medicine, a changed medicine unit (sediaan) or a deactivated mandatory tariff makes every trimester incomplete. The fix is always: correct the draft, then "Terbitkan ke Portal".
- **Obstetri book = tarif #4** "Buku Panduan Lengkap & ANC" (`MANDATORY_SERVICE_IDS` in `EstimasiBiayaDraft.js`; #3 was deactivated on 5 Dec 2026). The label shown to patients is the tariff's name. If that tariff is replaced again, change the id.
- **A deactivated source template does not block** (the medicines are copied into the draft); a deactivated medicine still does.
- **Staff warning:** `GET /api/estimasi-biaya/published-status` (`cost_estimates.view`, `publishedHealth` in `EstimasiBiayaPublish.js`) → `{published_at, complete, problems[]}`. `staff/public/scripts/shell/cost-estimate-alert.js` shows a red Dashboard card and the same list on the Estimasi Biaya page while `complete` is false (boot, every 10 min, after load/publish). No push, Telegram or sidebar dot.
- **First check when the page "does not work":** recompute the published preview on the VPS (`buildPreview` + `catalogFor`) and read `issues`.
- **Versions:** staff `v593`. Tests: `EstimasiBiayaDraftRoutes.test.js`, `CostEstimateAlert.test.js`.
- **Total only after "Hitung estimasi" (user request 18 Dec 2026):** `public/scripts/cost-estimate-view.js` shows "Belum dihitung" until the patient presses the button; any change (period, visits, repeats, book) hides the total again. The same view runs in the staff preview frame (`staff/public/estimasi-pasien-preview.html`), so its `?v=` and the frame's `?v=` in the page fragment change together with a staff bump. The Puppeteer scripts `tests/browser/patient-estimate-release.cjs` and `estimasi-biaya-smoke.cjs` still read the total without pressing the button (not updated). Patient `20261218hitung1`, staff `v594`.

### 87. Kartu Darurat (18 December 2026)

Spec: `docs/superpowers/specs/2026-12-18-kartu-darurat-design.md`. Plan: `docs/superpowers/plans/2026-12-18-kartu-darurat.md`. Mockup: `docs/design/kartu-darurat-contoh.html`. QA: `staff/backend/scripts/verify-emergency-card-isolated.js` (scratch DB on the VPS).

- **What:** a patient opens `/kartu-darurat.html` and sees her emergency medical card, built from her Klinik Privat record with no input from her. "Tunjukkan ke bidan/dokter jaga" shows a QR code; the midwife or doctor on duty scans it and reads the same card on `/kartu.html` without a login. "Simpan sebagai gambar" saves a PNG (text only, no code) for when there is no signal.
- **Data (user decision):** Klinik Privat visits only (`COALESCE(visit_location,'klinik_private') = 'klinik_private'`, status finalized/amended). The public page shows the card only, never the resume medis text. Rules: `services/EmergencyCardRules.js` (pure), loader `services/EmergencyCard.js`.
- **Empty is never "none":** allergy `-` or blank → "Belum tercatat" + "Tanyakan langsung ke pasien". "Tidak ada (Dicatat <date>)" only when the text is literally tidak / tidak ada. Operations empty → "Tidak ada yang tercatat di klinik". There is no "routine medicines" field: the line is "Obat dari kunjungan terakhir".
- **"Data lama."** only on data that changes (blood pressure, weight, USG lines, medicines, the headline diagnosis) older than 183 days. Never on allergy, operations, blood group or disease history.
- **Operations:** earlier caesareans from the `pregnancies` rows, plus `surgery_schedules` rows marked `completed` (source "Jadwal operasi, selesai <date>") and rows still `confirmed` with a date before today, printed with "(belum ditandai selesai)" and the source "Menurut jadwal operasi <date>". A schedule caesarean is printed unless the pregnancy history already has it (ended within 14 days). `surgery_schedules.status` is `planned|confirmed|in_progress|completed|cancelled|postponed`; the first version read only `confirmed` because the builder wrongly said there was no done status (found by the branch review).
- **Carried fields:** allergy, blood group and disease history blank or `-` at the newest visit come from the newest earlier Klinik Privat anamnesa that has them (`CARRIED_ANAMNESA_FIELDS`), with that date. Blood group also from the intake form (`patient_intake_submissions.payload`), printed "Menurut pasien, formulir identitas <date>".
- **Medicines:** billing obat items of the newest visit (name + cara pakai), then the typed therapy text.
- **Never locked:** `/kartu-darurat` is in `NEVER_LOCKED` of `pre-anamnesa-lock.js`. The public page answers 503 with a retry on a server failure, 404 only for a code that is wrong, expired or revoked.
- **Link:** `https://sisiwanita.id/kartu.html#<token>`; the page posts the token to `POST /api/emergency-card/open` and removes it from the address. Never put the token in a path or a query (logs). 32 random bytes; only the SHA-256 is stored (`emergency_card_links`); valid 6 hours; one active link per patient; a new link ends the old one; the patient can revoke it. The QR cannot be shown again after leaving the sheet (make a new one). Public route: 30 requests a minute, `noindex`, no-store, every failure is the same 404 "Kode tidak berlaku."
- **Patient routes:** `GET /api/patient/emergency-card`, `POST|DELETE /api/patient/emergency-card/link` (`routes/patient-emergency-card.js`); public `routes/public-emergency-card.js`. All four are in `security/patientRouteAccess.js`.
- **Gate (OFF at deploy):** `EMERGENCY_CARD_LIVE=true`; pilot list `EMERGENCY_CARD_PATIENTS` (comma-separated ids, empty = everyone). Gate off or patient outside the pilot → the page says "Kartu darurat belum dibuka untuk akun Anda." and every public link answers 404, so turning the gate off is the rollback. Review accounts read their card but cannot create a link. Env + `pm2 reload ... --update-env`, no deploy.
- **Entry points:** Beranda line (`public/scripts/patient-shell/home-emergency-card.js`, loaded by a dynamic import in `home-visits.js`; the home shell file is not touched) and a Dokumen sheet item. Both appear only when the server says the card is available (session flag `emergency_card_available`).
- **Look:** family of invoice design B: white paper, 6px green strip `#1f6f64`, Barlow Semi Condensed values, red `#8a2f2f` only for the "Baca dulu" block. View `public/scripts/emergency-card-view.js`, CSS `public/styles/emergency-card.css`. Card text blocks are `<div>`, not `<p>`/`<h1>`: the portal theme forces every `<p>` to 12px and its own heading font with `!important`.
- **Browser check:** `CHROME_PATH=<chrome binary> node tests/browser/emergency-card.cjs [output dir]` (local server, mocked API).
- **Deploy order:** run `20261218_emergency_card_links.sql` BEFORE the ff-merge, then reload the backend. Then the verifier on the VPS, then pilot with `EMERGENCY_CARD_PATIENTS=P2026669` and the live check (open, make a code, scan it on another phone, revoke, save the picture, close and open again in a fresh session).
- **Not verified at build time:** no MySQL in the build session, so the verifier and every query ran only against test doubles; how many patients have blood group and allergy recorded is unknown.
- **Versions:** patient `20261218darurat1`; no staff bump.
- **Deployed 18 Dec 2026 23:20 WIB (PR #57 + verifier fix 97f2de017):** migration run, verifier 29/29 on the VPS scratch DB (the first version failed: `medical_records` is UNIQUE (mr_id, record_type), one anamnesa row per visit). Pilot `EMERGENCY_CARD_LIVE=true`, `EMERGENCY_CARD_PATIENTS=P2026669` (backup `/root/backups/env-pre-emergency-card-pilot-20261218-232239`). P2026669 is a review account: its card loads but it CANNOT make a link (403), so the QR/scan check needs a real patient in the pilot list. Since 23:24 WIB the pilot is `P2026669,P2026510` (the user's own account; backup `/root/backups/env-pre-emergency-card-pilot2-20261218-232431`); API cycle create → open → revoke → 404 passed. The user then ran the phone check on P2026510 and confirmed "berhasil" (scan on another phone, revoke, save picture, fresh session). **OPEN TO ALL patients since 18 Dec 2026 23:40 WIB (user decision):** `EMERGENCY_CARD_PATIENTS` removed (backup `/root/backups/env-pre-emergency-card-all-20261218-234033`); a non-pilot patient's card loads. Rollback = add `EMERGENCY_CARD_PATIENTS=P2026510` or `EMERGENCY_CARD_LIVE=false`, then `pm2 reload ... --update-env`.

### 88. Tanggungan Petugas (18 December 2026)

Spec: `docs/superpowers/specs/2026-12-18-staff-liability-design.md`. Service: `staff/backend/services/StaffLiabilityService.js`. Test: `StaffLiability.test.js`; scratch DB `verify-stock-opname-isolated.js` (53 checks).

- **Record only (user decision):** which staff bear an approved stock shortage and what has been paid. It never writes stock, batches, movements, payroll or closing. The system never creates a liability and never proposes a person: a count shows goods are missing, not who caused it.
- **Where it starts:** an approved request with `quantity_delta < 0`. After "Setuju" the page asks "Apakah selisih ini ditanggung petugas?"; approved cards have the button "Tanggungan petugas". Bulk approval does not ask.
- **Amounts:** default = quantity x purchase cost (`effectiveUnitCost`); the total of active liabilities of one request may not pass quantity x selling price. One shortage can be split over several staff ("Bagi rata"); one staff once per request.
- **Who can be chosen:** active staff except the doctor and the finance manager.
- **Tab "Tanggungan"** in Audit Obat: per staff, filter open / all. "Catat pembayaran" (date not in the future, amount at most the rest, method `tunai | transfer | potong_gaji`) and "Hapus tanggungan" (reason required; the row and its payments stay, status `waived`). States: `open`, `paid` (derived from payments), `waived`.
- **Routes:** `/api/drug-audit/liabilities`, `/adjustment-requests/:id/liabilities`, `/liabilities/:id/payments`, `/liabilities/:id/waive` (`requireDoctorRole`). Staff: `GET /api/staff-liabilities/mine` (staff id from the token only; exempt as `staff-liabilities-self` in `accessControlRegistry.js`), shown as the Dashboard card "Tanggungan Saya" while something is open. Payroll: `GET /api/staff-payroll/liabilities-outstanding`, shown as "Sisa tanggungan" under the staff name.
- **No payroll deduction:** "Potong gaji" is only a payment method typed by hand. Before the first real deduction, check the wage-deduction rules (PP 36/2021, not verified here).
- **Migration** `20261218_staff_liabilities.sql` before the code: the request list reads `staff_liabilities`. **Before rolling code back past this change** nothing needs cleaning (older code ignores the tables).
- **Versions:** staff `v598`.

### 89. Kesehatan Saya: Cards for Non-Pregnant Patients, Stage 1 (19 December 2026)

Spec: `docs/superpowers/specs/2026-12-19-gyn-cards-stage1-design.md`. Plan: `docs/superpowers/plans/2026-12-19-gyn-cards-stage1.md`. QA: `staff/backend/scripts/verify-gyn-cards-isolated.js` (scratch DB on the VPS, 41 checks), `CHROME_PATH=<chrome> node staff/backend/tests/browser/gyn-cards.cjs [output dir]` (local server, mocked API, 390x844).

- **What:** a patient with NO ongoing `pregnancies` row sees up to three cards: "Kontrol berikutnya", "Siklus haid", "Hasil USG ginekologi". On Beranda the section "Kesehatan saya" (up to three lines) sits under the visit panel; the full cards are on `/kesehatan-saya.html`. A pregnant patient, or one outside the pilot, gets `{success:true, available:false}` and nothing else. Built only from data that already exists: no new staff field, no migration, no notification.
- **User decisions (19 Dec 2026):** age groups set default cards, the patient's status sets the real ones; no breast screening card, in any stage; the USG card is one entry per visit (DRD), never merged across visits or hospitals; the echo, septa and dinding of a mass are never shown; IUD and implant share one card and the IUD check is yearly (both stage 2, not built).
- **Cycle rules that would surprise you** (`services/PatientGynCardsRules.js`): never a default 28-day cycle; the length is the average of the patient's logged gaps (1 to 59 days), else the clinic `siklus_mens` (15 to 60). Patient log vs clinic anamnesa HPHT: the newest date wins, equal = patient. A clinic HPHT older than 183 days or in the future is ignored. A period older than 60 days gives no cycle day and no estimate (a late period never gets a date). `metode_kb` suntik_3bln / suntik_1bln / implant: no estimate. Under 10 years: no card; 50 or older with no period for over a year (or none recorded): no card; a pregnancy ended within 183 days with no later logged period: no card. Under 20 logs the first day of her period inline (`can_log 'inline'`, posts to `/api/fertility-calendar`) and the page never links to Kalender Kesuburan; 20 and older get the "Catat haid" link.
- **Kontrol rules:** source is the planning record of the newest finalized/amended Klinik Privat visit only (any category); `tidak_perlu` = no card. State `booked` while an active booking (`confirmed`, `pending`, `pending_confirmation`, walk-in included) is dated today or later; `upcoming` when the date is ahead; `overdue` up to 90 days past, then no card. Any Klinik Privat record (draft too) created on the kontrol day or later counts as a visit and removes the card. No Kontrol card when its source visit is an obstetri visit dated on or before the `ended_on` of the newest ended pregnancy.
- **More rules:** the clinic cycle source is the newest gyn visit that has an anamnesa record (a visit with only a USG is skipped), and its date is the `record_date`. The inline first-period save refuses a date later than today ("Tanggal tidak boleh di masa depan.") and sends no request.
- **USG rules:** entries come from gyn_repro / gyn_special visits of any hospital (finalized/amended), newest first, each with its own `mr_id`, date and place label; the newest entry's mioma, endometrium and massa lines carry `previous` from the next older entry that has the line. A record with no finding (only photos or technique ticks) is not an entry. Card words and units are the resume's (`GYN_LABELS`); `PatientGynCardsWords.test.js` fails when a form word changes.
- **Never leak:** the patient id comes only from the token; `medical_records` is read by `patient_id` and `mr_id` (an `mr_id` is not unique across patients); the highest `version`, then `id`, wins.
- **`APPROVED_STATIC_CONTENT = false`** in `public/scripts/gyn-cards-view.js` hides the pattern notes of the cycle card until dr. Dibya approves the texts.
- **Gate (OFF at deploy):** `GYN_CARDS_LIVE=true`; pilot `GYN_CARDS_PATIENTS` (comma-separated ids, empty = everyone). Env + `pm2 reload ... --update-env`, no deploy.
- **Endpoint:** `GET /api/patient/gyn-cards` (`routes/patient-gyn-cards.js`, no-store, whitelisted in `security/patientRouteAccess.js`); a database error answers 500 and Beranda then shows no section.
- **Files:** `services/PatientGynCardsRules.js` (pure), `services/PatientGynCards.js` (reads), `public/scripts/gyn-cards-view.js` (drawn on both), `public/scripts/patient-shell/home-gyn-cards.js` (loaded by `home-visits.js`; only `?v=` strings changed in `patient-menu-shell.js`), `public/kesehatan-saya.html` + `public/scripts/kesehatan-saya.js`, `public/styles/gyn-cards.css`.
- **Versions:** patient `20261219sehat1`; no staff bump.
- **Checks run (19 Dec 2026):** browser script passed in local Chrome (`CHROME_PATH=<chrome.exe>`; the worktree needs `NODE_PATH` pointing at a checkout that has express and playwright); scratch-DB verifier 41/41 on the VPS.
- **Deployed 19 Dec 2026 01:20 WIB (1027a03cc):** pilot `GYN_CARDS_LIVE=true`, `GYN_CARDS_PATIENTS=P2026669,P2026510` (backup `/root/backups/env-pre-gyn-cards-pilot-20261219-012035`). Both pilot accounts have an ongoing pregnancy, so both get `{available:false}` (correct): no card has been seen live yet. A live look needs a non-pregnant patient in the pilot list. Rollback = `GYN_CARDS_LIVE=false` + `pm2 reload ... --update-env`.
- **Test pregnancy closed (19 Dec 2026, user decision):** P2026510 (Alicia, the user's own test account) pregnancy 754 set `ended`, outcome `unknown`, `ended_on` 2026-12-18 (backup `/root/backups/pregnancy-754-pre-close-20261219-012451.sql`). She now gets `available:true` with all three cards empty: no gyn visit, her only finalized visit is obstetri before the end (no Kontrol), and no period logged after the end (no cycle). Logging a period dated 2026-12-19 or later in Kalender Kesuburan brings the cycle card.
- **Cycle is its own Beranda card (19 Dec 2026, user decision, patient `20261219siklus1`):** in "Kesehatan saya" the cycle is no longer a line: `homeLines` returns it as `{card:true, value, details, action, log}` and `home-gyn-cards.js` draws "Hari ke-N" large, last period, estimate, average, clinic source, and a "Kalender Kesuburan" button (`/fertility-calendar.html`). Under 20 the card has the date field and Simpan instead (no calendar link); saving uses `saveFirstPeriod` with the token passed from `home-visits.js` and redraws the section. Kontrol and USG stay lines to `/kesehatan-saya.html`. The card reads the same periods Kalender Kesuburan saves. P2026510's test pregnancy end moved to 2026-11-30 so her period of 2026-12-03 counts (cycle day 17 on 19 Dec).

### 90. Pesan WhatsApp + Tanya Dokter over Meta (19 December 2026)

Spec: `docs/superpowers/specs/2026-12-19-whatsapp-inbox-tanya-dokter-meta-design.md`. Plan: `docs/superpowers/plans/2026-12-19-whatsapp-inbox-tanya-dokter-meta.md`.

- **Pesan WhatsApp (read only):** what patients send to the clinic WhatsApp number is stored (`wa_messages` inbound, `body_text` max 4096 chars, `message_type`; media is never downloaded, only its type) and shown on the staff page "Pesan WhatsApp" (`GET /api/whatsapp-inbox`, permission `whatsapp_inbox.view`, delegable; sidebar item + page injected by `scripts/shell/whatsapp-inbox-nav.js`, page `scripts/pages/whatsapp-inbox-page.js` via the feature loader, container `whatsapp-inbox-page`). There is NO reply box: the number does not chat. Red dot = `nav-whatsapp-inbox` (inbound rows with `purpose IS NULL`). The text is cleared after 183 days (cron 03:30 WIB, the row stays). Rows from before this change show "[Isi tidak disimpan]". The auto reply now says the message can be read by clinic staff.
- **Consent sentence:** the WhatsApp consent question ends with "Balasan Anda ke nomor itu dapat dibaca staf klinik." (`public/scripts/wa-consent.js`).
- **Tanya Dokter → doctor's WhatsApp:** Fonnte is no longer used (its device was disconnected; the doctor never received the questions). With `TANYA_WA_NOTIFY_ENABLED=true` a new question and every patient follow-up are sent to `TANYA_WA_DOCTOR_PHONE` with Meta template `tanya_dokter_baru` (Utility, id; params nama, kode, pertanyaan; text cut at 600 chars → 560 + " ... (lanjutan di panel staf)", " [dengan foto]"), ref ids `<QST>` and `<QST>:r<replyId>` (`services/TanyaDoctorForward.js`). Only questions assigned to `TANYA_WA_DOCTOR_USER_ID` (or unassigned) are forwarded. The send is not awaited by the patient request.
- **Answer from WhatsApp:** the doctor presses Balas on the forwarded message; Meta's `context.id` finds the question (`services/TanyaDoctorInbound.js`). Without Balas, `QSTxxxx: jawaban` still works. The answer is saved by `services/TanyaDoctorAnswer.js` (`saveDoctorAnswer`, also used by the staff panel route) under the assigned doctor account (role `dokter`), the patient gets the usual notification, and the doctor gets a short free-form confirmation. Photos/voice are refused; closed questions get no answer; a duplicate Meta delivery is ignored (row `purpose 'tanya_dokter_jawab'`, text not stored there). While the switch is on, messages from the doctor's number never enter the patient inbox and a STOP from it opts nobody out.
- **Old routes removed:** `/api/patient-questions/whatsapp/webhook` (GET/POST) and `TANYA_WA_WEBHOOK_SECRET` / `STAFF_PANEL_URL` are gone.
- **Dashboard warning:** `GET /api/patient-questions/staff/forward-status` (doctor + finance manager) compares open questions (5 min – 7 days old) with send rows; no row, `failed` or `skipped` = problem, plus a configuration problem. Card "Tanya Dokter tidak terkirim ke WhatsApp dokter" (`scripts/shell/tanya-forward-alert.js`), hidden when the switch is off.
- **Migration** `20261219_whatsapp_inbox.sql` (column `message_type`, permission row) BEFORE the ff-merge: the webhook writes the column.
- **Switch on only after** Meta approves `tanya_dokter_baru` and the user agrees to a live test. Production had `TANYA_WA_NOTIFY_ENABLED=true` (old Fonnte path): set it to `false` BEFORE the ff-merge, or every new question is sent with an unapproved template and leaves a `failed` row that is never resent. Before switching on, check that the doctor's number is not in `wa_opt_outs` (the card reports it as "Nomor WhatsApp dokter tercatat berhenti berlangganan"). On first switch-on the card lists every open question of the last 7 days: they truly never reached the doctor. Unverified: the Meta price of a utility template, and that `context.id` arrives on a reply to a template message.
- **Versions:** staff `v599`, patient `20261219wa1`.

### 91. Staff Menu Groups and Families (19 December 2026)

Spec: `docs/superpowers/specs/2026-12-19-staff-menu-families-design.md`. Plan: `docs/superpowers/plans/2026-12-19-staff-menu-families.md`.

- **One grouping, defined once.** The sidebar headers in `index-adminlte.html` are the 8 groups (KLINIK & JADWAL, PASIEN, PERCAKAPAN, KONTEN PORTAL, OBAT & TARIF, KEUANGAN, TIM, MONITORING & SISTEM; Dashboard before the first header). `shell/menu-groups.js` (`window.staffMenuGroups`) maps header to group; the desktop compact sidebar and the phone "Lainnya" sheet both use it. No exception lists. The submenu "Private" and the hidden items `nav-record-history`, `nav-pengaturan`, `nav-import-fields` are gone from the sidebar (pages stay).
- **Families** (`shell/menu-families.js`, `FAMILIES`): related pages are one sidebar menu with a tab bar above the page: Rumah Sakit, Jadwal & Booking, Pasien, Percakapan (Tanya Dokter, Chat Bantuan, Chat Komunitas, Inbox Pasien, Pesan WhatsApp), Konten Portal, Kelahiran, Obat (incl. Stok Opname), Aktivitas. The member `<li>`s keep their ids, permissions, routes and red-dot keys; they move into a hidden nested list under a family `<li>` without an id. A tab exists only when that page is visible to the staff member; one visible tab = the page's own menu, no tab bar. Clicking a family opens the last-used tab (localStorage `staff_menu_family_tab_v1:<staff id>`), else the first.
- **Tab bar** `nav#staff-family-tabs` (first child of `.content-wrapper`, own classes, not `.nav-link`); a tab calls the member's own `.nav-link.click()`. Its height is `--staff-family-tabs-height`; full-height pages subtract it (Chat Bantuan in `staff-shell.css`, Chat Komunitas re-measures on `staff:menu-family-tabs-resized`). `page:changed` resolves the page key first (registry navId or sidebar id), because `staffPageRegistry.activate()` fires it before `hideAllPages()`.
- **Dots:** `menu-new-badges.js` mirrors `[data-menu-dot="family:<key>"]` (lit when any visible member has a dot) and tab dots; re-applied on `staff:menu-families-changed` and `staff:menu-family-tabs-rendered`. Desktop shortcuts for nested members (Tanya Dokter, Pasien Baru) are proxies `li.staff-compact-shortcut-proxy` that click the member link.
- **Adding a new sidebar menu:** put its `<li id>` under the right header in `index-adminlte.html` (or inject it after the right anchor, like `stock-opname-nav.js` / `whatsapp-inbox-nav.js`); add it to a family in `FAMILIES` only when it belongs to one; add its activity source in `menu-activity-sources.js` (section 41); add its Kelola Akses `location` in `accessControlCatalog.js` using the new names ("Group → Family → Page"). `StaffMenuStructure.test.js` checks the groups, families and location strings.
- **Release notes:** staging needs all four arguments (`--repository-root <worktree> --release-base /var/www/dokterdibya-staff-releases --version vNNN --source-commit <sha>`) and runs as root (release folders are root-owned). The verifier takes paths relative to `staff/public` (no leading `/`), at least two `--version`, `--expected-current-version`; check `https://dokterdibya.com` and `https://www.dokterdibya.com` (sisiwanita.id does not serve the staff panel).
- **Versions:** staff `v600` (groups), `v601` (families).

### 92. Kesehatan Saya Stage 2: Skrining, KB & Vaksin HPV (19 December 2026)

Spec: `docs/superpowers/specs/2026-12-19-gyn-cards-stage2-design.md`. Plan: `docs/superpowers/plans/2026-12-19-gyn-cards-stage2.md`. QA: `staff/backend/scripts/verify-health-events-isolated.js` (scratch DB on the VPS, runs the migration twice), `CHROME_PATH=<chrome> node staff/backend/tests/browser/health-events.cjs [output dir]` (local server, mocked API, 390x844).

- **What:** dated records of cervical screening, IUD/implant (pasang, kontrol, lepas) and HPV vaccine doses, entered by staff and by the patient, shown as three more cards (Skrining leher rahim, KB, Vaksin HPV) on `/kesehatan-saya.html` and as lines in the Beranda "Kesehatan saya" section, plus one portal reminder per due date. Same gate as stage 1 (`GYN_CARDS_LIVE` / `GYN_CARDS_PATIENTS`, section 89); a pregnant patient still gets `{available:false}`.
- **Tables** (migration `20261219_patient_health_events.sql`, never created at runtime): `patient_health_events` (`kind` skrining_serviks | kb_pasang | kb_kontrol | kb_lepas | hpv_dosis, `event_date`, `date_precision` day|month, `detail` JSON, `source` staff|patient, `mr_id` staff only, `place` patient only, soft delete `voided_at/by/void_reason`), `patient_health_reminders` (UNIQUE patient + key + due date), `patient_health_bill_dismissals` (UNIQUE item_table + item_id). Constants `constants/healthEvents.js`; pure rules `services/PatientHealthEventRules.js`; DB `services/PatientHealthEvents.js` (every query filtered by `patient_id`).
- **Staff card** "Skrining, KB & Vaksin HPV" in the obstetri, gyn_repro and gyn_special anamnesa (`components/shared/health-events-card.js`). It saves on its own; it never joins the anamnesa "Simpan" or `record_data`. Routes `/api/health-events`: `GET /patient/:id` and `/patient/:id/bill-suggestions` (`medical_records.view`); `POST /patient/:id`, `PUT /:id`, `POST /patient/:id/bill-suggestions/dismiss` (`anamnesa.edit`); **`POST /:id/confirm` and `DELETE /:id` are dokter/bidan only** (`assertCanClose`, UI `window.isPregnancyCloserUser`). Every add, edit, confirm, void and dismiss goes to the activity log with only patient id and event id.
- **Patient entries:** "Tambah riwayat" on each card (`public/scripts/health-events-form.js`), `POST /api/patient/health-events`, `PUT|DELETE /api/patient/health-events/:id` (patient id from the token; only her own `source='patient'` rows, a staff row id answers 404). No kolposkopi, result Normal / Tidak normal / Tidak tahu. A month-only date is stored as the 1st with `date_precision 'month'`. After a successful save the form closes at once, also when the redraw fails (no second POST). For each kind whose card is `null` (age/anamnesa rules hide it), `/kesehatan-saya.html` shows one row under the cards with "Tambah riwayat skrining leher rahim / KB / vaksin HPV" that opens the same form, so a patient can always record (not when `available` is false; Beranda keeps the card rules). Editing a row prefills its own `life_years` and `planned_doses`.
- **Staff wins:** a patient entry within 30 days of a staff entry of the same kind (for HPV: the same dose number) is not counted; month-only dates are compared as the 15th of that month. A patient entry never overwrites, hides or deletes a staff row. "Konfirmasi" copies the patient row into a staff row (with the open visit's `mr_id`) and voids the patient row ("Dikonfirmasi klinik") in one transaction; a "Tidak tahu" result or a month-only date must be completed by staff first (the server refuses a month-only row confirmed without `event_date`: 400 "Isi tanggal pemeriksaan yang sebenarnya.").
- **Lepas Pasang** = `kb_lepas` `replaced:true` + `kb_pasang` on the same day; the card shows the new device, not "dilepas". A `kb_lepas` ends a `kb_pasang` only on a strictly later day; a removal on the same day never ends it (bill "Lepas IUD" + "Pasang IUD" recorded as two rows shows the device).
- **Bill suggestions:** items of confirmed/paid main and additional bills, matched by `item_name` (never `item_code`): Pasang/Lepas/Lepas Pasang IUD or implan, Pap smear, IVA, Vaksin HPV ("Injeksi KB" matches nothing; "Lepas Pasang" is one suggestion, never also "Pasang"). Hidden when a staff event of that kind lies within ±1 day of the bill date, or after "Abaikan". "Catat" saves with the **bill's** `mr_id`, not the open visit.
- **Resume medis** prints only the events saved for that visit (`loadVisitHealthEvents(patientId, mrId)` in `routes/medical-records.js`) and **never** a staff note (the resume text is published to the patient). `detail.note` never reaches any patient response.
- **`HEALTH_SCHEDULE_APPROVED = false`** (constant) hides every "berikutnya", "masa pakai sampai", overdue line and every reminder until dr. Dibya approves the intervals (screening 3/5 years, IUD/implant life, IUD check 12 months, HPV dose plans, age windows 30-65 and 9-26). An abnormal, pending or unknown screening result and any kolposkopi never get a next date.
- **Reminders** (`services/HealthReminderJob.js`, daily 07:30 WIB in `appointmentScheduler.js`): only with `GYN_REMINDERS_LIVE=true` AND the schedule approved. Due within 30 days → one `patient_notifications` row (type `reminder`, link `/kesehatan-saya.html`) + push; at most one per patient per run, the others wait (no reminder row) for the next day. The reminder row is claimed before sending (unique key, no double send). A due date first seen in the past gets a row with `sent_at` NULL and is never reminded. No WhatsApp.
- **Gates at deploy:** cards follow the stage 1 pilot; `GYN_REMINDERS_LIVE` OFF; `HEALTH_SCHEDULE_APPROVED` false. Env + `pm2 reload ... --update-env` for the env switch; the constant needs a deploy.
- **Deploy order:** stage staff release `v602` → run `20261219_patient_health_events.sql` BEFORE the ff-merge → ff-merge → reload backend → run the verifier on the VPS scratch DB. **Before rolling code back past this change** nothing needs cleaning (older code ignores the tables).
- **Verifier:** ran on the VPS scratch DB on 19 Dec 2026, 51/51 passed.
- **Not verified yet:** the staff card was checked only on a fixture page with a SweetAlert2 stand-in, not in the real Private Clinic page; no live save as a pilot patient in a fresh session (rule 9.5); the reminder job has never sent a real notification.
- **Versions:** staff `v602`, patient `20261220sehat3`.

### 93. Trimester 1: GS and CRL as Sizes, Automatic Age (19 December 2026)

Spec: `docs/superpowers/specs/2026-12-19-first-trimester-size-dating-design.md`. Test: `FirstTrimesterSizeDating.test.js`.

- **Form (obstetri USG, Trimester 1, single and each twin embryo):** GS is the mean sac diameter in **cm** (`gs_cm`), CRL stays in cm (`crl`). "Usia Kehamilan" is read-only: from CRL when CRL is filled, else from GS (`firstTrimesterAge` at the top of `usg-obstetri.js`, `window.updateFirstTrimesterAge(prefix)`).
- **Formulas:** CRL = Hadlock 1992 (CRL in cm, coefficients as in PMC4387083 table 1; the original paper was not read), used for 0.2 to 8.4 cm. GS = diameter in mm + 30 days, used for 0.2 to 3.3 cm. Outside the range: "Di luar rentang rumus", nothing saved.
- **HPL stays manual (user decision).** The computed age never writes HPL, HPHT or the pregnancy dating.
- **Saved:** `gs_cm`, `crl`, `ga_days`, `ga_source` (`crl` | `gs`), `ga_weeks` (one decimal). The age is computed once in the form; the resume prints the saved result ("Usia Kehamilan (dari CRL): 7 minggu 0 hari").
- **Old records** keep `gs` in weeks and a typed `ga_weeks`: the form carries the old `gs` in a hidden field ("Data lama: N minggu"), and the resume prints them as before.
- **Baca dari Foto** returns the GS size in cm (`t1_gs_cm`) and no longer fills the Trimester 1 age.
- **Versions:** staff `v603`.

### 94. Kesehatan Saya: Kontrol After a Pregnancy or an Operation, KB Decisions (20 December 2026)

No spec file: the scope was agreed in chat (user decisions 20 Dec 2026). It extends sections 89 and 92; same gate, same page.

- **Kontrol card from an event** (`eventKontrolCard` in `PatientGynCardsRules.js`, read in `PatientGynCards.js`): after a pregnancy ended (`reason` `pasca_salin` for a live birth, `lanjutan` for every other end) or after a `completed` operation of `surgery_schedules` (`pasca_operasi`). Shown from day 7; due on day 42 (pregnancy) or day 14 (operation); overdue 90 days, then gone. The card has the same shape as the doctor-set one plus `reason`.
- **Which event:** the later date; on the same day the operation wins (a caesarean shows as pasca operasi).
- **Doctor's date vs event:** a planning `kontrol_date` on or after the event stays; an older one is dropped. This replaces "no Kontrol card after an ended pregnancy" of section 89: the planning card is still dropped, but from day 7 the event card takes its place.
- **Visit since the event:** any `sunday_clinic_records` row of any hospital (draft too) created from day 3 after the event removes the card. Days 0 to 2 are taken as the birth or operation stay itself (`EVENT_VISIT_MIN_DAYS`, an assumption, not checked against data).
- **Never names the outcome:** the patient answer carries only `lanjutan`; titles are "Kontrol lanjutan" / "Sudah waktunya kontrol".
- **No reminder:** the event card sends no notification. Only Beranda and `/kesehatan-saya.html` show it.
- **Implant = 3 years, every type** (`DEVICE_LIFE_YEARS.implan_2` was 5). The card uses the constant, also for rows saved with `life_years: 5`; only "IUD hormonal (lainnya)" keeps its own years. A resume already generated keeps its printed "5 tahun".
- **IUD check = yearly USG:** texts say "kontrol USG" (card, Beranda line, reminder). Interval unchanged (12 months).
- **Pill:** `kbCard` returns `{family:'pil', pill_alarm:true}` when the newest gyn anamnesa says `metode_kb: 'pil'` and no device is recorded. The card links to `/jadwal-vitamin.html?tambah=pil-kb`, which opens the alarm form as "Pil KB" at 21:00 (an existing "Pil KB" alarm opens for editing). With no KB card, the row under the cards has "Alarm minum pil KB". The alarm is the existing vitamin reminder: stored on that phone only (localStorage), not on the server.
- **Suntik KB:** not built (user decision: wait).
- **Schedule approved (20 Dec 2026, user decision):** `HEALTH_SCHEDULE_APPROVED = true`. dr. Dibya approved every interval of `constants/healthEvents.js`: screening 3 years (Pap, IVA) and 5 years (HPV DNA), IUD tembaga 10 years, IUD hormonal 52 mg 8 years, implant 3 years, yearly IUD USG check, HPV dose plans, age windows 30-65 and 9-26. Patients in the gate now see "berikutnya", "masa pakai sampai" and overdue lines. This replaces the "hidden until approved" rule of section 92. Reminders stay off until `GYN_REMINDERS_LIVE=true` on the VPS (env + `pm2 reload ... --update-env`).
- **Verifiers:** both scratch-DB verifiers now copy `surgery_schedules` (the cards read it); `verify-gyn-cards-isolated.js` has checks 7a to 7f. NOT RUN (no MySQL in the build session).
- **Browser check:** `tests/browser/gyn-cards.cjs` scenario 1b/1c (operation card, pill card, alarm form) passed in local Chromium.
- **Versions:** patient `20261220sehat3`, staff `v605` (v604 was deployed without a staged snapshot on 20 Dec 2026 and is burned). No migration.

### 95. Wajib Lapor Persalinan: Completing Ended Pregnancies (20 December 2026)

Spec: `docs/superpowers/specs/2026-12-20-pregnancy-birth-details-prompt-design.md`. Plan: `docs/superpowers/plans/2026-12-20-pregnancy-birth-details-prompt.md`. Rules: `staff/backend/services/PatientBirthDetailsRules.js`.

- **Who is asked:** the existing pregnancy report pop up (section 49) now has two groups. Group 1 (`kind: 'ongoing'`) behaves as before. Group 2 (`kind: 'complete'`) asks about the patient's newest ELIGIBLE ended `pregnancies` row (unknown outcome, or a birth with empty place or delivery method) within 2 years (reference date `ended_on`, else `hpl`, else `hpht + 280`, WIB calendar days), only when group 1 asks nothing; so a patient who is pregnant now can be asked about an earlier pregnancy. Never asked: rows whose `review_reason` contains "Digabung dari pasien lain" or "Kemungkinan duplikat setelah gabung pasien" (patient merge artefacts), and an unknown-outcome row whose HPHT is within 14 days of an ongoing row's HPHT (the same pregnancy). The pop up cannot be closed (no close/skip button, no backdrop or Escape close, no "data tidak sesuai" answer). The form is `public/scripts/birth-details-prompt.js`, called by `pregnancy-report-prompt.js`.
- **What the answer may change:** only columns that are EMPTY when the row is read `FOR UPDATE`; `status` stays `ended`, `ended_by_patient` is untouched, no row is inserted, `birth_congratulations` and `pregnancy_outcomes` are never touched. A staff edit between status and submit is not overwritten; a row no longer eligible answers 409 "Data kehamilan sudah berubah. Muat ulang halaman.". Methods: Normal = `Spt B (Spontan)`, `SC (Caesar)`, `Vakum`, `Forceps`; SC/Vakum/Forceps with no indication get "Menurut pasien, indikasi belum diisi".
- **Audit:** `pregnancies.patient_birth_report` (JSON: answer, ended_on, place, delivery, filled) + `patient_birth_report_at`; `needs_review = 1`, `review_reason` = "Dilengkapi pasien", or "Jawaban pasien tidak cocok dengan tanggal" when the answer does not fit the stored dates; an earlier reason is kept ("<old>; <new>"), so read it with `includes`, never `===`. The report's `ended_on` is set only when the patient gave the date. Staff see the badge "Dilengkapi pasien" and one line "Menurut pasien: …" on the history card (her answer as a label first, then only the fields in `filled`, date as "1 Mei 2026"), and "(dilengkapi pasien)" in the Kelola Pasien visit modal. All of it is escaped; a malformed JSON value hydrates to `null`.
- **Neutral copy:** patient text never names a stored outcome; when the outcome is known the section is titled "Tempat dan cara persalinan".
- **Push:** daily job `services/PregnancyReportPushJob.js` (table `pregnancy_report_pushes`): title "Mohon lengkapi data persalinan Ibu" (bell message empty, push body = the title), link `/patient-menu.html`, type `system`, no `popup_on_open`, at most 100 patients per run, group 1 first, one push per cycle.
- **Gates (all OFF at deploy):** `BIRTH_DETAILS_PROMPT_LIVE=true` turns group 2 on, `BIRTH_DETAILS_PROMPT_PATIENTS` (comma-separated ids, empty = everyone) limits it, `PREGNANCY_REPORT_PUSH_LIVE=true` turns the daily push on. Env + `pm2 reload ... --update-env`, no deploy.
- **Deploy order:** stage the staff release, run `20261220_pregnancy_birth_details_report.sql` (two columns + `pregnancy_report_pushes`) BEFORE the ff-merge, ff-merge, reload backend. **Before rolling code back past this change** nothing needs cleaning (older code ignores the columns and table).
- **Known limits:** a birth that is known but has an empty date is not asked for the date (ruling); a group-2 bell push that fails is never retried; the native Android app is not changed.
- **Versions:** patient `20261220lapor2`, staff `v606`.

### 96. Bayar dengan OVO (21 December 2026)

Spec: `docs/superpowers/specs/2026-12-21-ovo-payment-design.md`. Browser check: `CHROME_PATH=<chrome> node tests/browser/ovo-payment.cjs [output dir]` (from `staff/backend`, mocked API).

- **What:** method `ovo` = Duitku `OV` (type `ewallet`), offered next to VA and QRIS for prepay packages, premium packages and Klinik Privat bills (main and additional). The patient pays on Duitku's page (`paymentUrl`, same tab) and comes back; paid status still comes only from the callback plus Check Transaction. OVO could already pay our QRIS; this only removes the download step on her own phone.
- **Gate (closed by default):** `DUITKU_OVO_LIVE=true` opens it, `DUITKU_OVO_PATIENTS` (comma-separated ids, empty = everyone) limits it; `DUITKU_DISABLED_METHODS=ovo` also hides it. Env + `pm2 reload ... --update-env`, no deploy. `enabledPaymentMethods(patientId)` needs the patient id: without one, a pilot list hides OVO.
- **Never for "Isi saldo"** (`getTopupFees` assumes a flat fee). Expiry 60 minutes. The clinic bears the fee.
- `payment_url` reaches the portal only for a pending `ewallet` order with an https page (`publicPaymentUrl`). An OVO transaction without `paymentUrl` is a gateway failure, so no order stays open with no way to pay.
- **Expiry rule everywhere:** `type === 'va'` gets the VA expiry, every other type 60 minutes. Staff labels come from the method label ("OVO", never "Virtual Account OVO").
- **Production check 21 Dec 2026:** Get Payment Method lists `OV` (totalFee 0, as for every method; the real fee is not verified). `SA`, `DA`, `LA` are not offered.
- **Before opening to all:** one small real OVO payment by the user, then update the patient and cashier guides in `docs/operations/pembayaran-tagihan-klinik-privat/` and the hero text of `bayar-estimasi.html` (they still name only VA and QRIS).
- **Versions:** patient `20261221ovo1`, staff `v607`. No migration.

### 97. Harga Beli Rupiah Bulat dan Koreksi Harga Batch (24 December 2026)
Spec: `docs/superpowers/specs/2026-12-24-batch-cost-correction-design.md`. Plan: `docs/superpowers/plans/2026-12-24-batch-cost-correction.md`.

- **Why:** batch 292 (Ossovit, faktur Enseval 126104984) was entered as 5,65 instead of 5.648; the wrong unit cost was copied into every stock movement and into `obat_sales.cost_total/profit`.
- **Price field rule** (`staff/public/scripts/rupiah-input.js`, `window.RupiahInput`): whole rupiah per unit, 1..99999999, thousand dots added while typing, a typed dot is ignored, a comma is refused with `Tanpa koma. Tulis rupiah bulat, contoh 5648 menjadi Rp5.648.`; after a comma further digits are ignored (except on an empty field) and submit is blocked until the value is corrected (`hasCommaWarning()`). Paste: dots only at thousand positions, at most 8 digits. Server (`utils/rupiah-price.js`): `PRICE_NOT_WHOLE_RUPIAH`; 409 `PRICE_OUT_OF_RANGE` when the price is more than 5x away from the latest other batch or the base price, passes with `confirm_price: true`. Known gap (user's rule): `5647.90` typed with a dot becomes 564.790.
- **Correction flow** (`services/BatchCostCorrectionService.js`, table `batch_cost_corrections`): staff with `inventory.purchase` request (`POST /api/inventory/batches/:batchId/cost-correction/preview`, `POST /api/inventory/batches/:batchId/cost-corrections`, `GET /api/inventory/cost-corrections`, `POST /api/inventory/cost-corrections/:id/cancel`); a doctor decides on Audit Obat (`GET /api/drug-audit/cost-corrections`, `POST .../:id/approve|reject`). Approve carries the impact fingerprint; one transaction rewrites the batch, its stock movements, sale `cost_total/profit`, clinic return `stock_allocations`, and `obat.default_cost_price` only when it equals the old price. A non-doctor cannot approve their own request (`SELF_APPROVAL`). Codes: `CORRECTION_PENDING`, `ALREADY_DECIDED`, `BATCH_COST_CHANGED`, `IMPACT_CHANGED`, `SALE_IN_PROGRESS` (a draft sale holds movements: retry), `APPLY_MISMATCH` (rolled back, logged).
- **Never correct a batch price by SQL.** Use the request + approval; `applied_json` keeps before/after.
- **Verifier:** `node scripts/verify-batch-cost-correction-isolated.js` (scratch database `batch_cost_qa_<ts>` only).
- **Open:** batch 292 is corrected by Urfi's request and dr. Dibya's approval after matching the faktur. Old odd batches still to check against invoices: 44, 102, 158, 178, 260, 146; before correcting them, query for same-drug movements at the old price without that `batch_id` and sales with `cost_total` below units x old price (not covered by the correction). `routes/analytics.js` HPP uses the current base price and does not follow a batch correction.
- **Versions:** staff `v608` (bump `STAFF_PWA_VERSION` in `sw.js` together with `index-adminlte.html`). Migration `20261224_batch_cost_corrections.sql` (new table only). Backup before the work: `/root/backups/pre-batch-cost-fix-20261224-085022.sql`.

### 98. POP-Q di Pemeriksaan Ginekologi + Laporan PDF (29 December 2026)

- **Form:** checkbox "POP-Q" in `components/shared/popq-card.js`, only for Klinik Privat visits of `gyn_repro` / `gyn_special`. Saved in `pemeriksaan_ginekologi` as `popq: { enabled, uterus, values, note }` (note = "Catatan POP-Q", max 500, printed on the report and in the resume). Nothing is prefilled; unticking saves `enabled: false`. An incomplete form shows no stage and makes no report.
- **Shared code** `staff/public/scripts/popq/` (stage, drawing, reading the form) is used by the form, the resume text and the PDF. `popq-logic.js` and `anatomy.js` are copies of the public tool in `/var/www/pop-q.dokterdibya.com`: change both.
- **Report:** saving the resume medis (`afterSundayClinicSave`) calls `services/popq/PopqReportService.js`: one PDF (pdfkit) per visit, `patient_documents.document_type = 'popq_report'` (migration `20261229_popq_report_document.sql`). POP-Q off/incomplete, or a resume reset, removes it. The save response carries `popqReport` (`published`, `incomplete`, `not_open`, `failed`). Changed numbers reach the patient only after the resume is generated again.
- **Patient:** button "Lampiran POP-Q" on the resume card in `dokumen-medis.html`; the staff WhatsApp resume message adds the link.
- **Signature:** `/var/lib/dokterdibya/signatures/<staff id>.png` (`DOCTOR_SIGNATURE_DIR`), never in git or a served folder. Used when a signer saved the examination (`medical_record_revisions.actor_id`), until someone else changes the POP-Q itself (`/popq...`); then the line stays blank. Another person's edit of only the date or the exam text is skipped: it neither signs nor unsigns.
- **Examination time (staff v616):** Pemeriksaan Ginekologi has a required "Tanggal & Jam Pemeriksaan" (`record_datetime`/`record_date`/`record_time`). Default without a saved time: now on the visit day (the appointment date when there is one), else the time of the visit (`examDateTime`), so a late write-up no longer shows the save time.
- **Visit date and time of a resume (user decision 29 Dec 2026, staff v617):** the title is `Resume Medis - Nama - 27/12/2026 17.37`, always the visit and never the moment of saving. One rule in `services/sunday-clinic/visitTime.js` (`resumeTitleOf`), used by the resume save, the Medify publish, `publish-from-mr` (the server replaces the title the page sends) and the date on the POP-Q PDF. `created_at` alone is wrong: about 36 visits were opened days before the appointment, and hospital visits are often typed in later. Only a date is shown when the only known time is a time of typing (night hours in the clinic, seconds in a hospital `created_at`, Medify's UTC stamp). Existing titles were changed once with `scripts/backfill-resume-titles.js` (dry run by default, `--apply`); visits whose USG is dated after the visit are skipped and listed.
- **Gate:** `POPQ_REPORT_LIVE=true`; pilot `POPQ_REPORT_PATIENTS` (comma-separated ids, empty = everyone). Env + `pm2 reload ... --update-env`, no deploy. The form and the resume text are not gated. **OPEN TO ALL patients since 29 Dec 2026 02:47 WIB (user decision):** `POPQ_REPORT_PATIENTS` removed (backup `/root/backups/env-pre-popq-all-20261229-024716`; pilot was P2026510). Rollback = add `POPQ_REPORT_PATIENTS=P2026510` or set `POPQ_REPORT_LIVE=false`, then reload.
- **Verifier:** `node scripts/verify-popq-report-isolated.js [out.pdf]` (scratch database only). Test: `PopqReport.test.js`. **Versions:** staff `v614`, `v615` (note, centred signature), patient `20261229popq1`.

### 99. Kronologi di Kartu Darurat (29 December 2026)

Spec: `docs/superpowers/specs/2026-12-29-kartu-darurat-kronologi-design.md`. Builds on section 87.

- **What:** the card also shows "Kondisi saat ini" (under "Baca dulu") and "Kronologi kunjungan" (one row per Klinik Privat visit, oldest first), on the patient's card, the public card behind the QR and the saved picture. A last visit older than 183 days: heading "Kondisi pada kunjungan terakhir" + "Data lama."
- **The AI never writes text for the card.** `services/EmergencyTimelineRules.js` (pure) numbers the filled fields of each visit, Haiku answers with numbers, the card prints those fields verbatim under fixed labels and dates. Do not go back to AI sentences: a word-by-word check of them let false statements through (review of 29 Dec 2026).
- **A field is printed whole or not at all**, never cut into lines, sentences or a first part: a heading ("menyangkal keluhan berikut"), a condition or a word at the end may govern all of it. Over 600 characters: "(catatan panjang, lihat resume medis)".
- **Set by code:** dates, gestational age (none after the pregnancy ended), blood pressure, diagnosis, the last pressure and the highest one before it (from 140/90 on, 9 months back) in "Kondisi saat ini", a rise (never a fall), danger signs (`ALARM`, printed even when not chosen), all medicines of a visit as one part, "(kehamilan yang sudah berakhir)", "(sebelum kehamilan sekarang)" (from the HPHT, not the link: a visit can be linked to the wrong pregnancy). Pulse and abdomen are not used: almost always the form default.
- **Visit dates** come from `sunday-clinic/visitTime.js` while the chronology is open for the patient (the whole card then uses them); with the gate off the card keeps `created_at`.
- **Sent to Anthropic:** the numbered fields after `scrub`: names of the patient and husband, phone, address, NIK, birth date and e-mail as stored, plus patterns. Free text can still hold something it misses; `public/privacy-policy.html` says so and must be live before any real record is sent. "Tidak ada" stored as an address or a husband's name is no identity (it took the words out of every sentence). A line of advice about intercourse ("HB suami istri", "hub. badan", "HB rutin") is dropped whole and marked "(sebagian anjuran tidak dicetak)"; it stays when that line holds a condition or a danger sign or the next line hangs on it. "Cek Hb" and "suami istri 1x1" (a dose) always stay. **`scrub` is only for what goes to Anthropic:** the card prints the record as typed, so a name, a phone number or a private remark in a complaint is printed too.
- **Copied history:** the form copies "Riwayat kehamilan ini" and "Riwayat penyakit" to the next visit. The first is kept only where it was first written, the second also at the last visit.
- **Sensitive diagnoses** (kondiloma, HIV/sifilis results, termination) are printed: decided by dr. Dibya on 29 Dec 2026.
- **Storage:** `emergency_card_timelines`, one row per patient, valid only while `facts_hash` matches the record, model and `PROMPT_VERSION`. Changing the prompt, the facts or the model makes every summary again. Written after the resume medis is saved, at 03:40 WIB, or in the background when a card without a valid summary is opened; the reader never waits. Max 3 attempts per hash, 30 minutes apart. A failing chronology never hides the card.
- **Gates:** `EMERGENCY_TIMELINE_LIVE`, pilot `EMERGENCY_TIMELINE_PATIENTS` (ids, empty = everyone), `EMERGENCY_TIMELINE_AI_LIVE`, `EMERGENCY_TIMELINE_AI_MODEL`. `EMERGENCY_TIMELINE_AI_OPT_OUT` (ids) = patients who refuse the AI: nothing is sent and the chronology shows the record's own words. Env + `pm2 reload ... --update-env`; turning the first gate off is the rollback.
- **Deploy order:** run `20261229_emergency_card_timelines.sql`, ff-merge, reload. Then `node scripts/build-emergency-timelines.js` (counts), `--send --review 20` (report with medical data in `/var/lib/dokterdibya/kronologi-kartu-darurat/`, mode 600), dr. Dibya reads it, after a change of the rules `--send --again <file.kunci.txt>` (the same patients), `--send --all`, pilot, everyone.
- **QA:** `node scripts/verify-emergency-card-isolated.js` (scratch DB, invented AI answers), `CHROME_PATH=<chrome> node tests/browser/emergency-card.cjs [output dir]`. Tests: `EmergencyTimeline*.test.js`, `EmergencyCardPage.test.js`, `BuildEmergencyTimelines.test.js`.
- **Wording (wish of dr. Dibya, 29 Dec 2026):** the card says "dipilih otomatis", never "AI"; the announcement does not mention the selection. The privacy policy keeps naming the AI and Anthropic. Each line of "Kondisi saat ini" is a block with space above it, on the page and in the picture.
- **Announcement published 29 Dec 2026 18:38 WIB (user: "setuju"):** patient #38 "Kartu Darurat Kini Memuat Kronologi Kunjungan Anda" (890 pop ups, push 68 sent / 1 failed, no WhatsApp). Published from the server with the route's own `sendAnnouncementToAllPatients` in a one-time script, without a staff token, so no `announcement:new` socket event was sent. Do not publish it again.
- **Versions:** patient `20261229kartu1`; no staff bump.
- **State 29 Dec 2026:** open for everyone (`EMERGENCY_TIMELINE_LIVE`, `EMERGENCY_TIMELINE_AI_LIVE`; no pilot list), approved by dr. Dibya. Choices made for 681 of 683 patients, the other two records are empty. New and changed visits go to Haiku by themselves. The first review of 20 patients led to `PROMPT_VERSION` 5.

### 100. NIK Pasien (30 December 2026)

Spec: `docs/superpowers/specs/2026-12-30-patient-nik-design.md`. Plan: `docs/superpowers/plans/2026-12-30-patient-nik.md`.

- **User decision: stages 1 and 2 only.** The NIK is typed by the patient (registration, Profil, before a Klinik Privat booking); only its form is checked, then staff look at the KTP. No SATUSEHAT, BPJS or Medify check, and the NIK is never taken from Medify. Purpose: the portal holds the NIK so patients can later send health data to any facility.
- **Table `patient_identities`** (migration `20261230_patient_identities.sql`), one row per patient, kept out of `patients` because many staff routes read every column of that table. `nik` is indexed, not unique. Never add a `nik` column to `patients`, and never store a NIK in the intake payload.
- **One rule file** `public/scripts/nik-rules.js` (portal and server): 16 digits after removing spaces and dots; digits 7-12 against the birth date (women: day + 40) is only a warning. `owner`: `self`, `mother` (under 17 only; at 17 her own NIK is asked), `none` with a reason (`wna`, `belum_terbit`).
- **Service** `services/PatientIdentity.js`. The full NIK leaves it only through `reveal()`, and the staff route refuses when the activity log line cannot be written. Everything else is masked (`3506********0001`). Never log a NIK, put it in a URL, or send it to an AI (`EmergencyCard.loadIdentity` scrubs it).
- **Patient:** `GET|PUT /api/patient/identity`, form `public/scripts/patient-nik-form.js` (`PatientNikForm`), max 3 changes a day. The birth date is saved from this form only while the patient has none.
- **Booking:** `/book` answers 400 `NIK_REQUIRED` (never 409: the page reads that as "slot already taken"); the page opens the form and books again after the save. A failure to read the NIK lets the booking through. Walk-ins and hospital bookings never ask.
- **Staff:** row "NIK" in Detail Pasien (`shared/patient-identity-panel.js`, `/api/patient-identities`): view `patients.view`; Lihat NIK, Ubah and Sudah dicek (KTP / Kartu Keluarga) `patients.edit`. A new NIK, name or birth date makes the check outdated.
- **Gates:** `PATIENT_NIK_LIVE`, `PATIENT_NIK_PATIENTS` (ids, empty = everyone), `PATIENT_NIK_BOOKING_LIVE`. Env + `pm2 reload ... --update-env`; off = old behaviour, data stays. Review accounts are not forced unless the pilot list names them.
- **Merge:** a real NIK wins over "Tidak punya NIK". Run the migration BEFORE the code: the emergency card chronology reads the table.
- **QA:** `node scripts/verify-patient-identity-isolated.js` (scratch DB on the VPS), `CHROME_PATH=<chrome> node tests/browser/patient-nik.cjs [output dir]`.
- **Registration:** a database failure of the NIK never stops a registration (the booking asks again). Log only `error.code` there: a mysql2 error carries the whole statement, NIK included.
- **OPEN TO ALL patients since 30 Dec 2026 (user decision):** `PATIENT_NIK_LIVE=true`, `PATIENT_NIK_BOOKING_LIVE=true`, no pilot list (backup `/root/backups/env-pre-nik-20261230`). Live check with P2026669: refused without NIK, saved, still there in a fresh session, not in any log; the test NIK was removed. Rollback = `PATIENT_NIK_BOOKING_LIVE=false` (asks, not required) or `PATIENT_NIK_LIVE=false`, then `pm2 reload ... --update-env`.
- **Not seen live yet:** the staff row with a real staff login (only the live v618 code with mocked answers) and a real new registration.
- **Kelola Pasien list (v619):** a mark under the name: NIK kosong, NIK belum dicek, NIK ✓, Tanpa NIK, NIK ibu perlu diganti (`nik_status` from `statusesFor`, one query that never reads the NIK). It follows a change in Detail Pasien through the event `patient-nik-status`. Never use `_enrichFail` for it: that answers 503 for the whole patient list.
- **Versions:** patient `20261230nik1`, staff `v618`, list marks `v619`.

### 101. NIK Check Against BPJS (30 December 2026)

Spec: `docs/superpowers/specs/2026-12-30-nik-bpjs-check-design.md`. Replaces "no BPJS check" of section 100 (user decision, 30 Dec 2026). SATUSEHAT stays preferred later (it gives the IHS number), but Melinda has no SATUSEHAT codes yet.

- **Flow:** the patient ticks consent (never pre-ticked, optional; NIK form and Profil) -> a small separate program (`melinda-nik-check/`, systemd service `cek-nik` on this VPS) takes the queue every minute -> asks BPJS VClaim with the access of RSIA Melinda -> compares name and birth date -> returns only `match | mismatch | not_found | error`. Registration and booking never wait for it.
- **Keys (user decision 30 Dec 2026: on the server, no Melinda computer):** the BPJS keys are in `/etc/cek-nik/settings.json` (root, 600), never in the app `.env`, git or chat. Only the user types them: `ssh -t dokterdibya cek-nik-setup` (also to replace them). The risk told to the user: a break-in on this server as root also reaches Melinda's BPJS access. The shared secret is `PATIENT_NIK_BPJS_SECRET` in `.env`; `server/install.sh` copies it only when the settings file does not exist. The BPJS address itself carries the NIK (their API), so never log it.
- **Queue** (`claimBpjs` / `saveBpjsResult` in `PatientIdentity.js`, `POST /api/nik-check/claim|result`, header `X-Nik-Check-Secret`): own NIK only, consent present, no valid staff check. A random code per hand-out: a changed NIK or withdrawn consent makes a late answer void. At most 10 questions per NIK; ticking off and on does not reset that. A new name or birth date is compared again.
- **Marks:** `cocok_bpjs` "NIK cocok BPJS", `beda_bpjs` "Data berbeda, cek KTP"; the KTP check by staff always wins; `not_found` stays "NIK belum dicek" with a note. The patient never sees the result.
- **Program:** throwaway account (`DynamicUser`), restarts by itself, logs only counts: `journalctl -u cek-nik`. 300 questions a day, 2 seconds apart, one hour pause when BPJS refuses the keys. After a change of its code: `systemctl restart cek-nik`.
- **Gates:** `PATIENT_NIK_BPJS_LIVE`, `PATIENT_NIK_BPJS_SECRET` (32+ characters), pilot `PATIENT_NIK_BPJS_PATIENTS` (ids, empty = everyone). **OPEN TO ALL since 30 Dec 2026** (user: "langsung nyalakan"). Rollback = `PATIENT_NIK_BPJS_LIVE=false` + `pm2 reload ... --update-env`: the box disappears and the program gets 404. To stop only the questions: `systemctl disable --now cek-nik`.
- **Open:** the keys were typed and accepted by BPJS on 30 Dec 2026 21:43 (service active); no patient has consented yet, so no real comparison has been seen; no written permission from Melinda/BPJS yet; the match rule has only been tried on invented names and the user's own NIK. BPJS code 201 counts as "not found" only with a message such as "Tidak Sesuai" / "Tidak Ditemukan".
- **QA:** `NikBpjsCheck.test.js` (real queue + real program + BPJS stand-in), `verify-patient-identity-isolated.js` (31 checks), `tests/browser/patient-nik.cjs`. Migration `20261231_patient_identity_bpjs.sql` before the code.
- **Profil window:** `/profil.html` has almost no link in the portal; patients use the "Profil" window of the avatar (Beranda `patient-menu-shell.js`, other pages `patient-tool-shell.js`). Both draw NIK + consent with `public/scripts/patient-shell/profile-nik.js`. A new profile field must go there too, not only on `/profil.html`.
- **Versions:** patient `20261230bpjs1`, then `20261230nik2` (Profil window), staff `v620`.

### 102. New Portal Versions Reach Patients Who Never Close the Portal (30 December 2026)

User rule: always look from the patient's side, not the developer's. Never tell a patient, a staff member or the owner to close, reopen, refresh or clear anything to get a new version, in any app (repeated 31 Dec 2026 for the staff inbox app). If an update needs that, the update is not finished.

- **How it was:** opening any page always gives the newest one (HTML and JS come from the network), but an installed portal left on one page, mostly Beranda, kept the old version for days until the patient went to another page.
- **`public/scripts/portal-fresh.js`** (17 pages that show information): when she comes back to the portal, the page compares its own `?v=` with `CACHE_VERSION` of `/sw.js` and loads itself again when they differ. Not while there is typed text, a chosen photo, an open window, or a form used in the last 10 minutes; an open window only delays it until she closes that window, the rest until the next return.
- **Never on** a page with a booking, payment, form, code shown once or a running timer. The lists are `PAGES` and `NEVER` in `PortalFresh.test.js`: put every NEW patient page in one of them.
- **Every patient release must change the version everywhere at once** (replace the old string in `public/` and the tests). The test fails when a page's tag differs from `CACHE_VERSION`: such a page would load itself again on every return.
- **Limit:** a page that was already open before this release has no such script; it gets it at the patient's next change of page.
- **QA:** `CHROME_PATH=<chrome> node tests/browser/portal-fresh.cjs` (from `staff/backend`). **Versions:** patient `20261230segar2`.

### 103. Inbox Pasien App for Staff Phones (31 December 2026)

Spec: `docs/superpowers/specs/2026-12-30-staff-inbox-pwa-design.md`. Plan: `docs/superpowers/plans/2026-12-30-staff-inbox-pwa.md`. Staff guide: `docs/operations/inbox-pasien/panduan-staf.md`.

- **What:** a separate small PWA (`staff-inbox/`, no build step, under 100 KB) at `https://dokterdibya.com/inbox-pasien/`, only for reading and answering Inbox Pasien. Same tables and routes as the panel (`/api/community-chat`). Nginx block: `deployment/nginx/staff-inbox-location.conf`; it repeats HSTS because `add_header` lines in a location replace those of the server.
- **Login:** HttpOnly cookie `staff_inbox_device` (only its SHA-256 is stored, table `staff_inbox_devices`), exchanged at `POST /api/staff-inbox/session` for a 15-minute staff token. "Ingat password" = 30 days from the last opening, else 12 hours. The password itself is never stored. Token contents come only from `services/StaffTokenClaims.js`, for the panel too.
- **What signs phones out:** "Keluarkan" in Kelola Akses, a password change, deactivating the account. The older password scripts (`reset-*-password*.js`) do not. For a forgotten staff password use `ssh -t dokterdibya ganti-password-staf <users.new_id> [sementara]` (`scripts/set-staff-password.js`): the owner types it hidden, and the phones are signed out.
- **Push** (`services/StaffInboxPush.js`): every active staff member with `community_chat.view` and a phone with push on, for each PATIENT message. The payload holds the patient's name, never the text. For such a message the DocBoard push is skipped for staff who have the app, so nobody is rung twice. One retry after 5 s. `services/StaffInboxReminderScheduler.js` (09:00 WIB) warns phones in their last 3 days.
- **Number of messages:** one notification per patient (tag = slug) that says "3 pesan baru di Inbox Pasien"; the worker counts from the standing notification (`data.count`, `data.last`). The icon on Android cannot show that number: Chrome puts all web notifications of one address in one Android group and has no Badging API there (tried on the owner's S23 Ultra: always 1). iPhone and computers get it through `setAppBadge`. The owner chose to stay with the PWA (31 Dec 2026); a real number needs a native Android wrapper.
- **Sending:** each reply has a `client_message_id` (unique with room and author): a resend is answered with the saved message (`duplicate: true`). `own_ids=1` returns the caller's own ids only. A reply typed by one person never goes out under another person's login.
- **Schema:** the validator requires `community_chat_messages.client_message_id`; run `20261231_staff_inbox_app.sql` BEFORE the code or the whole chat answers 503.
- **Cache cleanup in the panel** (four places) must keep the worker under `/inbox-pasien/` and caches `inbox-pasien-*`, or "Perbarui Aplikasi" kills the notifications.
- **Header `X-Staff-Inbox: 1`** on every request of the app: some Android browsers look like the old patient app and would get 410.
- **Android: the app must be INSTALLED for notifications** when the staff panel is installed (same address). Chrome on Android 13+ then answers `requestPermission()` with `denied` at once, without a question, while `Notification.permission` stays `default` (`NotificationPermissionContext::DecidePermission`, `DoesOriginContainAnyInstalledWebApk`), whatever the phone settings say. The app then offers "Pasang". Each phone reports why its push is off: log line `Inbox Pasien push not on` (`install`, `held`, `silent`, `default`, `denied`, ...).
- **App release:** change the version in all files of `staff-inbox/` together (`StaffInboxApp.test.js`), no staff version needed.
- **ON since 31 Dec 2026 01:51 WIB (user decision, pilot on the owner's phone first):** backup `/root/backups/env-pre-inbox-app-on-20261231-015120`. A real phone, real push and iPhone were not tried yet at that time. The live Nginx block is a copy, `/etc/nginx/snippets/dokterdibya-staff-inbox.conf`: copy it again after a change.
- **Gate:** `STAFF_INBOX_APP_LIVE=true`. Off = routes answer 404, no push, no reminder, no menu item "Pasang Inbox Pasien di HP"; Kelola Akses still lists and removes phones. Env + `pm2 reload ... --update-env`.
- **QA:** `node scripts/verify-staff-inbox-isolated.js` (scratch DB on the VPS), `CHROME_PATH=<chrome> node tests/browser/staff-inbox.cjs` (from `staff/backend`).
- **Versions:** app `20261231inbox8`, staff `v621`.

### 104. Chat Staf in the Inbox Pasien App (1 January 2027)

- **User decision:** the staff chat of the panel is part of the separate Inbox Pasien app, and both stay one chat: same table `chat_messages`, same route `/api/chat/send`. It is the fixed first row "Chat Staf"; slug `@staf` (`TEAM` in `staff-inbox/core.js`, `sw.js` and `StaffInboxPush.js`, kept equal by a test).
- **In the app** `api.js` turns staff chat rows into the form of a conversation, so `room.js` serves both. Differences: no "colleague already answered" question, 1000 characters, writing is open to an account that only reads the patient inbox.
- **Read position** per staff member on the server: `staff_chat_reads.last_read_id` (only forwards). `POST /api/chat/read`, `GET /api/chat/summary` (first look = everything read), `last_read_id` in `GET /api/chat/messages`, socket event `chat:read` `{user_id, message_id}`. The panel popup reports what it shows while open and follows the phone; its badge now also counts unread messages right after loading.
- **Push** `notifyStaffMessage`: every signed-in phone with push on except the author's; title "Chat Staf", body "Pesan baru dari <nama>", never the text.
- **Resend:** `chat_messages.client_message_id`, unique with `user_id`; `own_ids=1` returns the caller's own ids only.
- **The app is called "Surat Wanita"** (user, 1 January 2027): title, manifest, notifications, panel labels "Pasang Surat Wanita di HP" and "Perangkat Surat Wanita". The panel menu and the permission keep "Inbox Pasien"; address and code names stay.
- **Patient photos** (user request): in the list and above the conversation, initials when there is none. `GET /api/staff-inbox/patient-photo/:id?v=<patient_photo>` (cookie of a signed-in phone, because `<img>` sends no token) gives a small WebP; `services/PatientPhoto.js` reads only `lh3.googleusercontent.com` and `profile-photos/`. `patient_photo` in the inbox answer is a version, never the address, and staff only.
- **A tapped photo** opens large (720 px, `size=large`) in the middle (`openZoom` in `ui.js`), patients and colleagues; it has its own history step, so the phone's back button closes only the photo.
- **Icon of the row and of its notification:** the coloured SW logo (`staff-inbox/logo-sw.png`, copy of `sw2v8-any-192x192.png`).
- **Photos** (user request): round 36 px at the left, at the first message of a block, not at the own ones, as in the panel. `GET /api/users/:id/photo?size=small` gives a 108 px WebP (stored photos are up to 1 MB, the standard picture 1.5 MB); no photo = the panel's standard picture, a failed load = initials.
- **Migration** `20270101_staff_chat_in_inbox_app.sql` BEFORE the code. Rollback needs no cleaning.
- **QA:** `verify-staff-inbox-isolated.js` (section staff chat), `StaffChatInInboxApp.test.js`, `tests/browser/staff-inbox.cjs` (`"" 1/3`, `2/3`, `3/3` side by side).
- **Versions:** app `20270101surat1`, staff `v623`.
