'use strict';

// Resolves the obat id of a Private Clinic bill item. Moved verbatim from billing.js so
// mark-paid and the stock opname bill snapshot can never resolve an item differently.
// MAIN uses the alias `bi` (sunday_clinic_billing_items), ADDITIONAL the alias `abi`
// (sunday_clinic_additional_billing_items).
const MAIN_BILL_ITEM_OBAT_ID_SQL = `COALESCE(
        NULLIF(CAST(JSON_UNQUOTE(JSON_EXTRACT(bi.item_data, '$.obatId')) AS UNSIGNED), 0),
        (SELECT o.id FROM obat o WHERE bi.item_code IS NOT NULL AND o.code = bi.item_code LIMIT 1),
        (SELECT o.id FROM obat o WHERE bi.item_code REGEXP '^[0-9]+$' AND o.id = CAST(bi.item_code AS UNSIGNED) LIMIT 1),
        (SELECT o.id FROM obat o WHERE LOWER(TRIM(o.name)) = LOWER(TRIM(bi.item_name)) ORDER BY o.is_active DESC, o.id ASC LIMIT 1)
    )`;

const ADDITIONAL_BILL_ITEM_OBAT_ID_SQL = `COALESCE(
        NULLIF(CAST(JSON_UNQUOTE(JSON_EXTRACT(abi.item_data, '$.obatId')) AS UNSIGNED), 0),
        (SELECT o.id FROM obat o
         WHERE abi.item_code IS NOT NULL
           AND o.code COLLATE utf8mb4_unicode_ci = abi.item_code COLLATE utf8mb4_unicode_ci
         LIMIT 1),
        (SELECT o.id FROM obat o
         WHERE LOWER(TRIM(o.name)) COLLATE utf8mb4_unicode_ci = LOWER(TRIM(abi.item_name)) COLLATE utf8mb4_unicode_ci
         ORDER BY o.is_active DESC, o.id ASC
         LIMIT 1)
    )`;

module.exports = { MAIN_BILL_ITEM_OBAT_ID_SQL, ADDITIONAL_BILL_ITEM_OBAT_ID_SQL };
