'use strict';

// A round picture of 36 to 44 px on a phone. Stored photos are up to 2 MB.
function smallPhoto(input) {
    return require('sharp')(input).rotate().resize(108, 108, { fit: 'cover' }).flatten({ background: '#ffffff' }).webp({ quality: 80 }).toBuffer();
}

module.exports = { smallPhoto };
