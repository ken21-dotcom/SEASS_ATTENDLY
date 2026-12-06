<?php
/**
 * ATTENDLY — four_point scan cycle regression test
 *
 * A four-scan event has to accept its whole AM In → AM Out → PM In → PM Out
 * cycle while the event is running. Every one of those scans lands mid-event,
 * so gating them on the check-out window anchored to end_time made the cycle
 * unreachable: the AM out was refused until an hour before the end, and by
 * then the PM scan was past the check-in window. Four-scan events are now
 * bounded by the event span instead, so this walks the cycle end to end.
 *
 * It also pins the scoping: a two-scan (in_out) event keeps the end-anchored
 * check-out window, and a four_point event still refuses scans before it opens.
 *
 * Run: php tools/four-point-cycle.test.php
 */

declare(strict_types=1);

$backend = __DIR__ . '/../attendly-backend';
require $backend . '/config/db.php';
require $backend . '/src/Response.php';
require $backend . '/src/Repository.php';

$config = require $backend . '/config/config.php';

/**
 * Probe mode: the parent asks this same file, in a child process, to attempt
 * one scan that must be rejected. Response::fail() calls exit(), so a refused
 * scan cannot be observed in-process.
 */
if (($argv[1] ?? '') === '--probe') {
    $action = (string) ($argv[2] ?? 'in');
    $eventId = (int) ($argv[3] ?? 0);
    $studentId = (int) ($argv[4] ?? 0);
    $repo = new \Attendly\Repository(get_db(), $config);
    echo json_encode($repo->checkInManual($eventId, $studentId, $action));
    exit(0);
}

error_reporting(E_ALL);
set_error_handler(static function (int $severity, string $message, string $file, int $line): void {
    throw new ErrorException($message, 0, $severity, $file, $line);
});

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

/**
 * Run one scan in a child process and return what the server answered.
 *
 * @return array<string,mixed>
 */
function probe(string $action, int $eventId, int $studentId): array
{
    $command = escapeshellarg(PHP_BINARY)
        . ' ' . escapeshellarg(__FILE__)
        . ' --probe ' . escapeshellarg($action)
        . ' ' . $eventId
        . ' ' . $studentId;
    $output = (string) shell_exec($command);
    $decoded = json_decode(trim($output), true);
    return is_array($decoded) ? $decoded : ['raw' => trim($output)];
}

$adminId = null;
$studentId = null;
$eventIds = [];

$cleanup = static function () use ($db, &$studentId, &$eventIds): void {
    foreach ($eventIds as $eventId) {
        $db->prepare('DELETE FROM attendance_records WHERE event_id = :id')->execute(['id' => $eventId]);
        $db->prepare('DELETE FROM events WHERE id = :id')->execute(['id' => $eventId]);
    }
    if ($studentId !== null) {
        $db->prepare('DELETE FROM students WHERE user_id = :id')->execute(['id' => $studentId]);
    }
    $db->exec(
        "DELETE FROM users WHERE email IN ('fourpoint.cycle.admin@example.test', 'fourpoint.cycle.student@example.test')"
    );
};

fwrite(STDOUT, "four-point-cycle.test.php\n");

try {
    $cleanup();

    $db->prepare(
        "INSERT INTO users (public_id, role, email, display_name, password_hash, status, must_change_password)
         VALUES ('FPCADM', 'administrator', 'fourpoint.cycle.admin@example.test', 'Cycle Admin', 'x', 'active', 0)"
    )->execute();
    $adminId = (int) $db->lastInsertId();

    $db->prepare(
        "INSERT INTO users (public_id, role, email, display_name, password_hash, status, must_change_password)
         VALUES ('FPCSTU', 'student', 'fourpoint.cycle.student@example.test', 'Cycle Student', 'x', 'active', 0)"
    )->execute();
    $studentId = (int) $db->lastInsertId();

    $db->prepare(
        "INSERT INTO students (user_id, student_id_number, first_name, last_name, school, program, year_level)
         VALUES (:uid, '2026-90061', 'Cycle', 'Student', 'School of Computing Studies', 'BSIT', '1')"
    )->execute(['uid' => $studentId]);

    $insertEvent = $db->prepare(
        "INSERT INTO events (public_id, name, event_date, start_time, end_time, venue, event_type,
                             event_category, semester, target_school, attendance_type, status, created_by)
         VALUES (:public_id, :name, :date, :start, :end, 'Room',
                 'mandatory', 'major', 'N/A', NULL, :attendance_type, 'scheduled', :by)"
    );

    // An eight-hour event that started half an hour ago: long enough that the
    // end-anchored check-out window (60 minutes) and the check-in window
    // (360 minutes) cannot both cover one AM/PM cycle.
    $insertEvent->execute([
        'public_id' => 'FPCLIVE',
        'name' => 'Four Point Cycle Event',
        'date' => date('Y-m-d'),
        'start' => date('H:i', strtotime('-30 minutes')),
        'end' => date('H:i', strtotime('+7 hours 30 minutes')),
        'attendance_type' => 'four_point',
        'by' => $adminId,
    ]);
    $cycleEventId = (int) $db->lastInsertId();
    $eventIds[] = $cycleEventId;

    // Same span, two scans only: must keep the end-anchored check-out window.
    $insertEvent->execute([
        'public_id' => 'FPCINOUT',
        'name' => 'In Out Window Event',
        'date' => date('Y-m-d'),
        'start' => date('H:i', strtotime('-30 minutes')),
        'end' => date('H:i', strtotime('+7 hours 30 minutes')),
        'attendance_type' => 'in_out',
        'by' => $adminId,
    ]);
    $inOutEventId = (int) $db->lastInsertId();
    $eventIds[] = $inOutEventId;

    // Starts in three hours: every scan is still refused until it opens.
    $insertEvent->execute([
        'public_id' => 'FPCFUTR',
        'name' => 'Future Four Point Event',
        'date' => date('Y-m-d'),
        'start' => date('H:i', strtotime('+3 hours')),
        'end' => date('H:i', strtotime('+11 hours')),
        'attendance_type' => 'four_point',
        'by' => $adminId,
    ]);
    $futureEventId = (int) $db->lastInsertId();
    $eventIds[] = $futureEventId;

    $repo = new \Attendly\Repository($db, $config);

    // ── The cycle itself ──
    $scan1 = $repo->checkInManual($cycleEventId, $studentId, 'in');
    check('scan 1 (AM in) is accepted', ($scan1['scanNumber'] ?? null) === 1, json_encode($scan1));
    check(
        'scan 1 records AM time in',
        str_contains((string) ($scan1['message'] ?? ''), 'AM time in'),
        (string) ($scan1['message'] ?? 'no message')
    );

    $scan2 = $repo->checkInManual($cycleEventId, $studentId, 'out');
    check('scan 2 (AM out) is accepted mid-event', ($scan2['scanNumber'] ?? null) === 2, json_encode($scan2));
    check('scan 2 closes the AM pair', ($scan2['checkOutTime'] ?? null) !== null, json_encode($scan2));

    $scan3 = $repo->checkInManual($cycleEventId, $studentId, 'in');
    check('scan 3 (PM in) is accepted after the check-in window', ($scan3['scanNumber'] ?? null) === 3, json_encode($scan3));
    check(
        'scan 3 records PM time in',
        str_contains((string) ($scan3['message'] ?? ''), 'PM time in'),
        (string) ($scan3['message'] ?? 'no message')
    );

    $scan4 = $repo->checkInManual($cycleEventId, $studentId, 'out');
    check('scan 4 (PM out) completes the cycle', ($scan4['scanNumber'] ?? null) === 4, json_encode($scan4));
    check('scan 4 closes the PM pair', ($scan4['checkOutTime'] ?? null) !== null, json_encode($scan4));

    $rows = $db->prepare(
        'SELECT scan_number, check_out_time FROM attendance_records
         WHERE event_id = :id AND student_id = :student ORDER BY scan_number'
    );
    $rows->execute(['id' => $cycleEventId, 'student' => $studentId]);
    $stored = $rows->fetchAll();
    check('the cycle is stored as two scan pairs', count($stored) === 2, 'rows=' . count($stored));
    // The AM row ends holding scan 2, the PM row ends holding scan 4.
    check(
        'stored scan numbers are the two completed pairs',
        array_map(static fn ($row) => (int) $row['scan_number'], $stored) === [2, 4],
        json_encode(array_map(static fn ($row) => (int) $row['scan_number'], $stored))
    );
    check(
        'both stored pairs are checked out',
        count(array_filter($stored, static fn ($row) => $row['check_out_time'] !== null)) === 2,
        json_encode($stored)
    );

    $fifth = probe('in', $cycleEventId, $studentId);
    check(
        'a fifth scan is refused',
        ($fifth['error']['code'] ?? null) === 'duplicate_checkin',
        json_encode($fifth)
    );

    // ── Scoping: the event-span rule belongs to four_point only ──
    $inOut = $repo->checkInManual($inOutEventId, $studentId, 'in');
    check('in_out check-in is accepted', ($inOut['action'] ?? null) === 'in', json_encode($inOut));
    $inOutOut = probe('out', $inOutEventId, $studentId);
    check(
        'in_out check-out keeps the end-anchored window',
        ($inOutOut['error']['code'] ?? null) === 'checkout_closed',
        json_encode($inOutOut)
    );

    // ── The window itself is still enforced for four_point ──
    $early = probe('in', $futureEventId, $studentId);
    check(
        'four_point refuses a scan before the event opens',
        ($early['error']['code'] ?? null) === 'checkin_closed',
        json_encode($early)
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

fwrite(STDOUT, "\n{$passed} four-point cycle assertions passed, {$failed} FAILED.\n");
if ($failed > 0) {
    exit(1);
}
