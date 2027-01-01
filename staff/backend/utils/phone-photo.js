'use strict';

// Square pictures for the phone. Stored photos are up to 2 MB.
const EDGES = { small: 108, large: 720 }; // the circle; the photo somebody tapped

function phonePhoto(input, size) {
    return require('sharp')(input).rotate().resize(EDGES[size], EDGES[size], { fit: 'cover' }).flatten({ background: '#ffffff' }).webp({ quality: 80 }).toBuffer();
}

module.exports = { EDGES, phonePhoto };
