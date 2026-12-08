# Duitku signature V2 (design)

Status: Approved by Boss 2026-12-08. Builds on the Duitku designs of 2026-11-10 (premium) and 2026-11-18 (checkup prepay).

## Why

Duitku's API docs (changelog December 2026, read 2026-12-08 at docs.duitku.com/api/id) added a `signatureVersion` parameter to Request Transaction. V1 is now labelled "Legacy" and V2 "Recommended". We never sent the parameter, so every live payment (VA and QRIS) uses V1. The docs give no V1 sunset date, but MD5 was also "legacy" before it was removed in April 2026.

V2 also closes a real gap in our code. A V1 callback signs only `merchantCode + amount + merchantOrderId`, not `resultCode`. `handleGatewayCallback` marks a pending order `failed` when `resultCode != '00'` without calling Check Transaction. Anyone holding one genuine V1 callback could replay it with a changed `resultCode` and fail a pending order. Paid status was never at risk, because marking paid always goes through Check Transaction.

## Facts this rests on (docs, 2026-12-08)

| Signature | V1 | V2 |
|---|---|---|
| Request Transaction (`v2/inquiry`) | merchantCode + merchantOrderId + paymentAmount | + email + paymentMethod |
| Callback | merchantCode + amount + merchantOrderId | + reference + paymentCode + resultCode + publisherOrderId |
| Check Transaction, Get Payment Method | one formula | unchanged |

- All signatures are lowercase-hex HMAC-SHA256 with the API key, fields joined with no separator.
- `signatureVersion` is a string, `'1'` or `'2'`, default 1 when absent, accepted only on Request Transaction.
- The callback for a transaction is signed with the version sent on its request. The callback carries no field saying which version it used, and the docs mention no dashboard setting.
- The docs give no usable test vectors and do not state outright that sandbox supports V2.

## Design

**Version by env, dual acceptance during the transition.** No database change.

- `DUITKU_SIGNATURE_VERSION=2` makes outgoing inquiries V2 (`signatureVersion: '2'` in the body). Any other value means V1, and the V1 payload stays byte-identical to before.
- The callback verifier (`callbackSignatureVersion(body)` → 0, 1 or 2) always accepts V2. It accepts V1 unless `DUITKU_CALLBACK_ACCEPT_V1=false`, and V1 can never be turned off while we still send V1.
- Strict V2 rule: `reference` and `resultCode` must be non-empty strings. If all four extra fields could be empty, the V2 string would equal the V1 string, and a stripped V1 callback would pass as V2. Absent `paymentCode` / `publisherOrderId` count as `''`; a non-string value is refused.
- Accepting both versions does not weaken forgery resistance: the key is the same and the signed messages differ. Storing the version per order would add a migration and a database read before authentication without adding protection.
- The route logs the matched version, and the `callback_received` event stores it, so the cutover can be watched without a migration.

## Rollout

1. Deploy with no env change. Production keeps sending V1 and accepts V1 and V2.
2. Sandbox proof with `scripts/duitku-sandbox-signature-probe.js` (sandbox merchant only, credentials from a root-only file, callback captured by a temporary listener). Boss pays in the simulator; Claude never does. It must show that sandbox accepts `'2'`, rejects a wrong V2 signature, and that our V2 formula matches the received callback, plus which callback fields are always filled.
3. Production flip: `DUITKU_SIGNATURE_VERSION=2` + `pm2 reload ... --update-env`, then one small real payment by Boss.
4. At least 72 h later, with no pending pre-flip orders and no V1 callbacks for 48 h: `DUITKU_CALLBACK_ACCEPT_V1=false`. Only then is the `resultCode` gap closed.

**Rollback:** remove `DUITKU_SIGNATURE_VERSION` and reload. V2 orders already issued keep verifying because V2 is always accepted.

**Failure modes:** a wrong V2 inquiry formula fails checkout at once (no money moves). A wrong V2 callback formula gets 400 and Duitku retries; `reconcilePendingOrders` still activates paid orders through Check Transaction within its 10-30 minute cycle.

## Out of scope

- Restricting the callback endpoint to Duitku's published IPs (needs to know whether anything proxies in front of nginx).
- The top-up fee decision (`totalFee` is 0 while the fee is charged to the merchant).
