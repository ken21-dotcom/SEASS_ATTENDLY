-- Migration 045: indexes for paginated student attendance/correction reads.
--
-- attendance_records has no created_at column. Its creation timestamp is
-- check_in_time (migration 004, DEFAULT CURRENT_TIMESTAMP), so the ordered
-- indexes below use check_in_time.
--
-- A plain student_id index already exists (idx_att_student) and event_id is
-- the leading column of uq_attendance_event_student_scan, so these composites
-- add the sort column without duplicating either key.
ALTER TABLE attendance_records
    ADD INDEX idx_attendance_student_checkin (student_id, check_in_time),
    ADD INDEX idx_attendance_event_checkin (event_id, check_in_time);

-- student_id and status are each already leftmost in an existing index;
-- this composite serves the student-scoped status filter directly.
ALTER TABLE attendance_correction_requests
    ADD INDEX idx_correction_student_status (student_id, status);

-- Withdrawal needs a status value the UI vocabulary already uses. The
-- original enum (migration 019) only allowed pending/approved/denied.
ALTER TABLE attendance_correction_requests
    MODIFY COLUMN status ENUM('pending','approved','denied','withdrawn')
        NOT NULL DEFAULT 'pending';
