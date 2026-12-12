const { formatDateLocal } = require('../utils/date');
const { ROLE_NAMES, isSuperadminRole } = require('../constants/roles');
const { updateQueueStatus } = require('./sunday-clinic/queue');

const NOT_YET_EXAMINED = ['menunggu', 'anamnesa'];

/**
 * "Periksa" in the Private Clinic list, pressed by the doctor on the day of the visit, also
 * starts the examination (status "diperiksa" + stopwatch). Staff only open the record.
 * updateQueueStatus never throws, so this cannot block opening the record.
 */
async function startExamForDoctor({ user, appointment, record, now = new Date() }) {
    const isDoctor = Boolean(user?.is_superadmin) || isSuperadminRole(user?.role_id) || user?.role === ROLE_NAMES.DOKTER;
    if (!isDoctor) return false;
    if (formatDateLocal(appointment.appointment_date) !== formatDateLocal(now)) return false;
    if (!NOT_YET_EXAMINED.includes(record.queue_status || 'menunggu')) return false;
    await updateQueueStatus(record.mr_id, 'diperiksa');
    return true;
}

module.exports = { startExamForDoctor };
