<?php
/**
 * ATTENDLY — worker job regression test
 *
 * Starts the real worker process, lets it drain one queued correction job,
 * and verifies the SQLite job status plus the MySQL audit and notification
 * rows the worker writes.
 *
 * Run: php tools/worker-job.test.php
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
$queuePath = __DIR__ . '/../attendly-backend/queue.sqlite';
$queue = new PDO('sqlite:' . $queuePath);
$queue->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$queue->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);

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
$jobId = null;
$process = null;
$workerLog = sys_get_temp_dir() . '/attendly-worker-test-' . getmypid() . '.log';

$cleanup = static function () use ($db, $queue, &$adminId, &$studentId, &$eventId, &$correctionId, &$jobId): void {
    if ($correctionId !== null) {
        $db->prepare("DELETE FROM notifications WHERE related_entity_type = 'attendance_correction_request' AND related_entity_id = :id")
            ->execute(['id' => $correctionId]);
        $db->prepare("DELETE FROM audit_logs WHERE table_name = 'attendance_correction_requests' AND record_id = :id")
            ->execute(['id' => $correctionId]);
        $db->prepare('DELETE FROM attendance_correction_requests WHERE id = :id')->execute(['id' => $correctionId]);
    }
    if ($eventId !== null) {
        $db->prepare('DELETE FROM events WHERE id = :id')->execute(['id' => $eventId]);
    }
    if ($studentId !== null) {
        $db->prepare('DELETE FROM students WHERE user_id = :id')->execute(['id' => $studentId]);
    }
    $db->exec("DELETE FROM users WHERE email IN ('worker.regression.admin@example.test', 'worker.regression.student@example.test')");
    if ($jobId !== null) {
        $queue->prepare('DELETE FROM job_queue WHERE id = :id')->execute(['id' => $jobId]);
    }
};

fwrite(STDOUT, "worker-job.test.php\n");

try {
    $cleanup();

    $db->prepare(
        "INSERT INTO users (public_id, role, email, display_name, password_hash, status, must_change_password)
         VALUES ('WRKADM2', 'administrator', 'worker.regression.admin@example.test', 'Worker Regression Admin', 'x', 'active', 0)"
    )->execute();
    $adminId = (int) $db->lastInsertId();

    $db->prepare(
        "INSERT INTO users (public_id, role, email, display_name, password_hash, status, must_change_password)
         VALUES ('WRKSTU2', 'student', 'worker.regression.student@example.test', 'Worker Regression Student', 'x', 'active', 0)"
    )->execute();
    $studentId = (int) $db->lastInsertId();

    $db->prepare(
        "INSERT INTO students (user_id, student_id_number, first_name, last_name, department, program, year_level, block)
         VALUES (:uid, '2026-90052', 'Worker', 'Regression', 'School of Computer Studies', 'BSIT', '1', 'A')"
    )->execute(['uid' => $studentId]);

    $eventDate = date('Y-m-d', strtotime('-1 day'));
    $db->prepare(
        "INSERT INTO events (public_id, name, event_date, start_time, end_time, venue, event_type,
                             event_category, semester, target_department, attendance_type, status, created_by)
         VALUES ('WRKEVT2', 'Worker Regression Event', :date, '08:00', '09:00', 'Room',
                 'mandatory', 'minor', 'N/A', NULL, 'single', 'completed', :by)"
    )->execute(['date' => $eventDate, 'by' => $adminId]);
    $eventId = (int) $db->lastInsertId();

    $db->prepare(
        "INSERT INTO attendance_correction_requests (student_id, event_id, requested_check_in_time, reason, status)
         VALUES (:student, :event, :time, 'Worker regression fixture', 'pending')"
    )->execute([
        'student' => $studentId,
        'event' => $eventId,
        'time' => $eventDate . ' 08:05:00',
    ]);
    $correctionId = (int) $db->lastInsertId();

    $repo = new \Attendly\Repository($db, $config);
    $jobId = $repo->enqueueJob('attendance_correction_request', [
        'correction_request_id' => $correctionId,
        'student_id' => $studentId,
        'event_id' => $eventId,
    ]);

    $descriptors = [
        0 => ['pipe', 'r'],
        1 => ['file', $workerLog, 'a'],
        2 => ['file', $workerLog, 'a'],
    ];
    $process = proc_open(
        [PHP_BINARY, __DIR__ . '/../attendly-backend/worker.php'],
        $descriptors,
        $pipes,
        dirname(__DIR__)
    );
    if (!is_resource($process)) {
        throw new RuntimeException('could not start worker.php');
    }
    fclose($pipes[0]);

    $jobRow = null;
    $deadline = microtime(true) + 15.0;
    while (microtime(true) < $deadline) {
        $stmt = $queue->prepare('SELECT status, attempts FROM job_queue WHERE id = :id');
        $stmt->execute(['id' => $jobId]);
        $jobRow = $stmt->fetch();
        if (($jobRow['status'] ?? '') === 'completed' || ($jobRow['status'] ?? '') === 'failed') {
            break;
        }
        usleep(250000);
    }

    $audit = $db->prepare(
        "SELECT action, table_name, record_id, new_values
           FROM audit_logs
          WHERE table_name = 'attendance_correction_requests' AND record_id = :id
          ORDER BY id DESC LIMIT 1"
    );
    $audit->execute(['id' => $correctionId]);
    $auditRow = $audit->fetch();

    $notes = $db->prepare(
        "SELECT user_id, type, message
           FROM notifications
          WHERE related_entity_type = 'attendance_correction_request'
            AND related_entity_id = :id
            AND user_id = :admin"
    );
    $notes->execute(['id' => $correctionId, 'admin' => $adminId]);
    $noteRows = $notes->fetchAll();

    check('queued job reaches completed', ($jobRow['status'] ?? '') === 'completed', (string) ($jobRow['status'] ?? 'missing'));
    check('worker records the audit entry', ($auditRow['action'] ?? '') === 'update', (string) ($auditRow['action'] ?? 'missing'));
    check('audit entry targets the correction request', (int) ($auditRow['record_id'] ?? 0) === $correctionId);
    check('audit entry marks the payload processed', str_contains((string) ($auditRow['new_values'] ?? ''), '"status":"processed"'));
    check('worker notifies the active administrator', count($noteRows) === 1, 'rows=' . count($noteRows));
    check('notification has the correction type', ($noteRows[0]['type'] ?? '') === 'attendance_correction_request');
    check(
        'notification message names the correction',
        str_contains((string) ($noteRows[0]['message'] ?? ''), 'request #' . $correctionId)
    );
} catch (Throwable $e) {
    $failed++;
    fwrite(STDERR, '  ERROR ' . $e->getMessage() . "\n");
    if (is_file($workerLog)) {
        $lines = file($workerLog, FILE_IGNORE_NEW_LINES);
        if ($lines !== false && $lines !== []) {
            fwrite(STDERR, "  worker log:\n    " . implode("\n    ", array_slice($lines, -10)) . "\n");
        }
    }
} finally {
    if (is_resource($process)) {
        $status = proc_get_status($process);
        if (($status['running'] ?? false) === true) {
            proc_terminate($process);
        }
        proc_close($process);
    }
    try {
        $cleanup();
    } catch (Throwable $e) {
        fwrite(STDERR, '  cleanup warning: ' . $e->getMessage() . "\n");
    }
    if (is_file($workerLog)) {
        unlink($workerLog);
    }
}

fwrite(STDOUT, "\n{$passed} worker assertions passed, {$failed} FAILED.\n");
if ($failed > 0) {
    exit(1);
}
