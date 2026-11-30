<?php
/**
 * ATTENDLY — four_point history regression test
 *
 * A four_point event stores one attendance row per AM/PM scan pair. Student
 * history must show one row per event (earliest check-in, latest check-out),
 * and the correction list must not duplicate the request for each scan row.
 *
 * Run: php tools/four-point-history.test.php
 */

declare(strict_types=1);

require __DIR__ . '/../attendly-backend/config/db.php';
require __DIR__ . '/../attendly-backend/src/Repository.php';

error_reporting(E_ALL);
set_error_handler(static function (int $severity, string $message, string $file, int $line): void {
    throw new ErrorException($message, 0, $severity, $file, $line);
});

$config = require __DIR__ . '/../attendly-backend/config/config.php';
$db = get_db();

$passed = 0;
$failed = 0;

function check(string $name, bool $condition, string $detail = ''): void
{
    global $passed, $failed;
    if ($condition) {
        $passed++;
        fwrite(STDOUT, "  ok    {$name}\n");
        return;
    }
    $failed++;
    fwrite(STDOUT, "  FAIL  {$name}" . ($detail !== '' ? " -> {$detail}" : '') . "\n");
}

$adminId = null;
$studentId = null;
$eventId = null;
$correctionId = null;
$attendanceIds = [];

$cleanup = static function () use ($db, &$adminId, &$studentId, &$eventId, &$correctionId, &$attendanceIds): void {
    if ($correctionId !== null) {
        $db->prepare('DELETE FROM attendance_correction_requests WHERE id = :id')->execute(['id' => $correctionId]);
    }
    foreach ($attendanceIds as $id) {
        $db->prepare('DELETE FROM attendance_records WHERE id = :id')->execute(['id' => $id]);
    }
    if ($eventId !== null) {
        $db->prepare('DELETE FROM events WHERE id = :id')->execute(['id' => $eventId]);
    }
    if ($studentId !== null) {
        $db->prepare('DELETE FROM students WHERE user_id = :id')->execute(['id' => $studentId]);
    }
    $db->exec("DELETE FROM users WHERE email IN ('fourpoint.admin@example.test', 'fourpoint.student@example.test')");
};

fwrite(STDOUT, "four-point-history.test.php\n");

try {
    $cleanup();

    $db->prepare(
        "INSERT INTO users (public_id, role, email, display_name, password_hash, status, must_change_password)
         VALUES ('FPTADM', 'administrator', 'fourpoint.admin@example.test', 'Four Point Admin', 'x', 'active', 0)"
    )->execute();
    $adminId = (int) $db->lastInsertId();

    $db->prepare(
        "INSERT INTO users (public_id, role, email, display_name, password_hash, status, must_change_password)
         VALUES ('FPTSTU', 'student', 'fourpoint.student@example.test', 'Four Point Student', 'x', 'active', 0)"
    )->execute();
    $studentId = (int) $db->lastInsertId();

    $db->prepare(
        "INSERT INTO students (user_id, student_id_number, first_name, last_name, department, program, year_level, block)
         VALUES (:uid, '2026-90051', 'Four', 'Point', 'School of Computer Studies', 'BSIT', '1', 'A')"
    )->execute(['uid' => $studentId]);

    $eventDate = date('Y-m-d', strtotime('-1 day'));
    $db->prepare(
        "INSERT INTO events (public_id, name, event_date, start_time, end_time, venue, event_type,
                             event_category, semester, target_department, attendance_type, status, created_by)
         VALUES ('FPTEVT', 'Four Point Regression Event', :date, '08:00', '17:00', 'Room',
                 'mandatory', 'major', 'N/A', NULL, 'four_point', 'completed', :by)"
    )->execute(['date' => $eventDate, 'by' => $adminId]);
    $eventId = (int) $db->lastInsertId();

    $insertAttendance = $db->prepare(
        "INSERT INTO attendance_records (event_id, student_id, check_in_time, check_out_time, verification_method, scan_number)
         VALUES (:event, :student, :check_in, :check_out, 'manual', :scan)"
    );
    foreach ([[2, '08:00:00', '12:00:00'], [4, '13:00:00', '17:00:00']] as [$scan, $checkIn, $checkOut]) {
        $insertAttendance->execute([
            'event' => $eventId,
            'student' => $studentId,
            'check_in' => $eventDate . ' ' . $checkIn,
            'check_out' => $eventDate . ' ' . $checkOut,
            'scan' => $scan,
        ]);
        $attendanceIds[] = (int) $db->lastInsertId();
    }

    $db->prepare(
        "INSERT INTO attendance_correction_requests (student_id, event_id, requested_check_in_time, reason, status)
         VALUES (:student, :event, :time, 'Four point regression fixture', 'pending')"
    )->execute([
        'student' => $studentId,
        'event' => $eventId,
        'time' => $eventDate . ' 08:05:00',
    ]);
    $correctionId = (int) $db->lastInsertId();

    $repo = new \Attendly\Repository($db, $config);
    $history = $repo->listStudentAttendance($studentId, 1, 50, 'date_desc');
    $corrections = $repo->listAttendanceCorrectionRequests($studentId);

    $row = $history['items'][0] ?? [];
    check('four_point history has one total row', $history['total'] === 1, 'total=' . $history['total']);
    check('four_point history returns one item', count($history['items']) === 1, 'items=' . count($history['items']));
    check('history keeps the earliest check-in', ($row['time'] ?? null) === '08:00', (string) ($row['time'] ?? 'missing'));
    check('history keeps the latest check-out', ($row['checkOutTimeLabel'] ?? null) === '17:00', (string) ($row['checkOutTimeLabel'] ?? 'missing'));
    check('correction request is not duplicated', count($corrections) === 1, 'rows=' . count($corrections));
    check(
        'correction current check-in is the earliest scan',
        str_contains((string) ($corrections[0]['currentCheckInTime'] ?? ''), '08:00:00'),
        (string) ($corrections[0]['currentCheckInTime'] ?? 'missing')
    );
} catch (Throwable $e) {
    $failed++;
    fwrite(STDERR, '  ERROR ' . $e->getMessage() . "\n");
} finally {
    try {
        $cleanup();
    } catch (Throwable $e) {
        fwrite(STDERR, '  cleanup warning: ' . $e->getMessage() . "\n");
    }
}

fwrite(STDOUT, "\n{$passed} four-point history assertions passed, {$failed} FAILED.\n");
if ($failed > 0) {
    exit(1);
}
