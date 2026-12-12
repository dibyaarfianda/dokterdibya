'use strict';

/**
 * The R2 bucket holds every kind of document, so a file route may only serve its own folders.
 */
function isKeyInFolders(key, folders) {
    return typeof key === 'string'
        && folders.some(folder => key.startsWith(`${folder}/`))
        && !key.split(/[\\/]/).some(part => part === '..' || part === '.');
}

module.exports = { isKeyInFolders };
