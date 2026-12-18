'use strict';

// One way to save a doctor's answer to a Tanya Dokter question, used by the staff panel route
// and by the WhatsApp reply of the doctor. Callers check who may answer and that the thread is
// not closed; this function only writes.
async function saveDoctorAnswer({ db, question, senderId, senderName, message, imageUrl = null, logger = console }) {
    await db.query(
        `INSERT INTO question_replies (question_id, sender_type, sender_id, message, image_url, created_at)
             VALUES (?, 'doctor', ?, ?, ?, NOW())`,
        [question.id, senderId, message, imageUrl]
    );

    if (question.status === 'open') {
        await db.query(
            `UPDATE patient_questions SET status = 'answered' WHERE id = ?`,
            [question.id]
        );
    }

    try {
        await db.query(
            `INSERT INTO patient_notifications (patient_id, type, title, message, link, created_at)
                 VALUES (?, 'system', ?, 'Pertanyaan Anda telah dijawab. Tap untuk melihat.', ?, NOW())`,
            [question.patient_id, `${senderName} Menjawab`, `/tanya-dokter.html?questionId=${encodeURIComponent(question.id)}`]
        );
    } catch (e) {
        logger.error('Error creating notification:', e && e.code ? e.code : 'unknown');
    }
}

module.exports = { saveDoctorAnswer };
