'use strict';

// Classify the operation itself, never a diagnosis such as "bekas SC".
const CAESAREAN = /\b(?:SC|RE-SC|ERACS|sectio\s+caesarea|caesarean(?:\s+section)?|cesarean(?:\s+section)?|operasi\s+caesar)\b/i;

/** parts: operation code / names / free text of a surgery schedule. True when the operation is a Caesarean. */
function isCaesareanOperation(parts) {
    return CAESAREAN.test((parts || []).filter(Boolean).join(' '));
}

module.exports = { isCaesareanOperation };
