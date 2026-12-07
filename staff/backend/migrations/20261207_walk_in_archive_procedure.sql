-- Walk-in bookings: archive_old_appointments must carry booking_source and
-- created_by_staff into sunday_appointments_archive, or an archived walk-in
-- would come back as a portal booking.
-- Run AFTER 20261207_walk_in_bookings.sql (which adds those columns).
-- Body is the live procedure plus the two columns; re-runnable (DROP IF EXISTS, then CREATE).

DELIMITER $$

DROP PROCEDURE IF EXISTS archive_old_appointments$$
CREATE PROCEDURE archive_old_appointments(
    IN days_old INT,
    IN archive_status VARCHAR(50)
)
BEGIN
    DECLARE archived_count INT DEFAULT 0;


    INSERT INTO sunday_appointments_archive
        (id, patient_id, patient_name, patient_phone, appointment_date, session,
         slot_number, chief_complaint, status, notes, cancellation_reason,
         cancelled_by, cancelled_at, created_at, updated_at, archived_at, archived_reason,
         booking_source, created_by_staff)
    SELECT
        id, patient_id, patient_name, patient_phone, appointment_date, session,
        slot_number, chief_complaint, status, notes, cancellation_reason,
        cancelled_by, cancelled_at, created_at, updated_at, NOW(),
        CONCAT('Auto-archived: ', archive_status, ' appointment older than ', days_old, ' days'),
        booking_source, created_by_staff
    FROM sunday_appointments
    WHERE appointment_date < DATE_SUB(CURDATE(), INTERVAL days_old DAY)
      AND status IN ('cancelled', 'completed', 'no_show')
      AND (archive_status = 'all' OR status = archive_status);

    SET archived_count = ROW_COUNT();


    DELETE FROM sunday_appointments
    WHERE appointment_date < DATE_SUB(CURDATE(), INTERVAL days_old DAY)
      AND status IN ('cancelled', 'completed', 'no_show')
      AND (archive_status = 'all' OR status = archive_status);

    SELECT archived_count as archived_appointments,
           ROW_COUNT() as deleted_from_main_table;
END$$

DELIMITER ;
