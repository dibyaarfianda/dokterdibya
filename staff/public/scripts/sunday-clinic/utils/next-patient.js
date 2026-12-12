const FINISHED = ['selesai_periksa', 'lunas'];
const NOT_YET_EXAMINED = ['menunggu', 'anamnesa'];
const sameMr = (a, b) => Boolean(a) && Boolean(b) && String(a).toUpperCase() === String(b).toUpperCase();

/**
 * The queue item whose examination a click in "Antrian Hari Ini" should start, or null when the click
 * only opens the record. Starts only for the doctor, only after the patient on screen is finished
 * (the queue status cannot go back, so a look at another patient mid-exam must not change it).
 */
export function patientToExamine({ isDoctor, queue, currentMrId, appointmentId }) {
    if (!isDoctor) return null;
    const current = queue.find(item => sameMr(item.mr_id, currentMrId));
    if (!current || !FINISHED.includes(current.queue_status)) return null;
    const next = queue.find(item => String(item.id) === String(appointmentId));
    if (!next || !NOT_YET_EXAMINED.includes(next.queue_status || 'menunggu')) return null;
    if (next.mr_id && next.visit_location && next.visit_location !== 'klinik_private') return null;
    return next;
}
