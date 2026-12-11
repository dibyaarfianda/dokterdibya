'use strict';

/**
 * Beranda "Info Terbaru" feed: patient notifications + active announcements.
 *
 * Publishing an announcement also inserts one patient_notifications row per
 * patient (type 'announcement', same title). Without this merge the same
 * announcement shows twice. A notification copy wins (tapping it marks it
 * read); it gets the announcement's full message. An announcement without a
 * copy (patient registered after it was sent) is kept.
 */
function normalizeTitle(value) {
    return String(value || '').trim().toLowerCase();
}

function mergeInfoFeed(notifications, announcements, limit) {
    const notes = Array.isArray(notifications) ? notifications : [];
    const anns = Array.isArray(announcements) ? announcements : [];

    const annByTitle = new Map();
    anns.forEach((ann) => {
        const key = normalizeTitle(ann.title);
        if (key && !annByTitle.has(key)) annByTitle.set(key, ann);
    });

    const coveredTitles = new Set();
    const mergedNotes = notes.map((note) => {
        if (String(note.type || '') !== 'announcement') return note;
        const key = normalizeTitle(note.title);
        const ann = annByTitle.get(key);
        if (!ann) return note;
        coveredTitles.add(key);
        const fullMessage = ann.full_message != null ? ann.full_message : ann.message;
        return { ...note, message: fullMessage != null ? fullMessage : note.message };
    });

    const remainingAnns = anns
        .filter((ann) => !coveredTitles.has(normalizeTitle(ann.title)))
        .map((ann) => {
            const { full_message, ...rest } = ann;
            return rest;
        });

    const max = Number.parseInt(limit, 10);
    const combined = [...mergedNotes, ...remainingAnns]
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    return Number.isFinite(max) && max > 0 ? combined.slice(0, max) : combined;
}

module.exports = { mergeInfoFeed };
