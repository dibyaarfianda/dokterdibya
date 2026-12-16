'use strict';

module.exports = Object.freeze({
    SPOT_ITEM_COUNT: 12,
    SPOT_RISK_COUNT: 4,
    DOCTOR_CHECK_DEFAULT: 5,
    RISK_DIFF_DAYS: 90,
    RISK_TOP_OUT_COUNT: 10,
    RISK_TOP_OUT_DAYS: 30,
    STAFF_COUNT_WINDOW_DAYS: 14,
    PENDING_BILL_DAYS: 14,
    MAX_COUNTED_QTY: 1000000,
    // Shelf photos: the server stores only its own WebP (long side 1280 px, quality 70).
    PHOTO_MAX_BYTES: 15 * 1024 * 1024,
    PHOTO_MAX_PER_ITEM: 3,
    PHOTO_LONG_SIDE: 1280,
    PHOTO_QUALITY: 70,
    PHOTO_RETENTION_MONTHS: 6,
    PHOTO_FOLDER: 'stock-opname-photos'
});
