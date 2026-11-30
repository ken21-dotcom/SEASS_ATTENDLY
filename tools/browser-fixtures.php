<?php
/**
 * Seed and remove the fixtures used by tools/browser-ui.test.js.
 *
 * Run standalone with `php tools/browser-fixtures.php seed` or `cleanup`.
 * The fixtures are deliberately isolated behind the BRW public-id prefix and
 * two @example.test accounts so a failed run can always be cleaned up.
 */
declare(strict_types=1);

require __DIR__ . '/../attendly-backend/config/db.php';

const FIXTURE_EMAILS = ['browser.admin@example.test', 'browser.student@example.test'];
const FIXTURE_PREFIX = 'BRW';
const FIXTURE_PASSWORD = 'BrowserTest!23';

/**
 * @return array{browserUsers:int,browserEvents:int}
 */
function browserFixtureCleanup(PDO $db): array
{
    $userIds = $db->query(
        "SELECT id FROM users WHERE email IN ('" . implode("','", FIXTURE_EMAILS) . "')"
    )->fetchAll(PDO::FETCH_COLUMN);

    $eventIds = $db->query(
        "SELECT id FROM events WHERE public_id LIKE '" . FIXTURE_PREFIX . "%'"
    )->fetchAll(PDO::FETCH_COLUMN);

    if ($userIds !== []) {
        $inUsers = implode(',', array_map('intval', $userIds));
        $createdEvents = $db->query(
            "SELECT id FROM events WHERE created_by IN ($inUsers)"
        )->fetchAll(PDO::FETCH_COLUMN);
        $eventIds = array_values(array_unique(array_map('intval', array_merge($eventIds, $createdEvents))));
    }

    if ($eventIds !== []) {
        $inEvents = implode(',', array_map('intval', $eventIds));
        $db->exec("DELETE FROM notifications WHERE related_entity_type = 'announcement:event' AND related_entity_id IN ($inEvents)");
        $db->exec("DELETE FROM audit_logs WHERE record_id IN ($inEvents)");
        $db->exec("DELETE FROM attendance_correction_requests WHERE event_id IN ($inEvents)");
        $db->exec("DELETE FROM attendance_records WHERE event_id IN ($inEvents)");
        $db->exec("DELETE FROM events WHERE id IN ($inEvents)");
    }

    if ($userIds !== []) {
        $inUsers = implode(',', array_map('intval', $userIds));
        $db->exec("DELETE FROM notifications WHERE user_id IN ($inUsers)");
        $db->exec("DELETE FROM audit_logs WHERE user_id IN ($inUsers)");
        $db->exec("DELETE FROM attendance_correction_requests WHERE student_id IN ($inUsers)");
        $db->exec("DELETE FROM attendance_records WHERE student_id IN ($inUsers)");
        $db->exec("DELETE FROM students WHERE user_id IN ($inUsers)");
        $db->exec("DELETE FROM users WHERE id IN ($inUsers)");
    }

    return [
        'browserUsers' => (int) $db->query(
            "SELECT COUNT(*) FROM users WHERE email IN ('" . implode("','", FIXTURE_EMAILS) . "')"
        )->fetchColumn(),
        'browserEvents' => (int) $db->query(
            "SELECT COUNT(*) FROM events WHERE public_id LIKE '" . FIXTURE_PREFIX . "%'"
        )->fetchColumn(),
    ];
}

/**
 * @return array<string,mixed>
 */
function browserFixtureSeed(PDO $db): array
{
    browserFixtureCleanup($db);

    $hash = password_hash(FIXTURE_PASSWORD, PASSWORD_DEFAULT);

    $insertUser = $db->prepare(
        'INSERT INTO users (public_id, role, email, display_name, password_hash, status, must_change_password)
         VALUES (:public_id, :role, :email, :display_name, :hash, :status, 0)'
    );
    $insertUser->execute([
        'public_id' => 'BRWADM',
        'role' => 'administrator',
        'email' => 'browser.admin@example.test',
        'display_name' => 'Browser Admin',
        'hash' => $hash,
        'status' => 'active',
    ]);
    $adminId = (int) $db->lastInsertId();

    $insertUser->execute([
        'public_id' => 'BRWSTU',
        'role' => 'student',
        'email' => 'browser.student@example.test',
        'display_name' => 'Browser Student',
        'hash' => $hash,
        'status' => 'active',
    ]);
    $studentId = (int) $db->lastInsertId();

    $db->prepare(
        'INSERT INTO students (user_id, student_id_number, first_name, last_name, department, program, year_level, block)
         VALUES (:user_id, :student_id_number, :first_name, :last_name, :department, :program, :year_level, :block)'
    )->execute([
        'user_id' => $studentId,
        'student_id_number' => '2026-90077',
        'first_name' => 'Browser',
        'last_name' => 'Student',
        'department' => 'School of Nursing',
        'program' => 'BSN',
        'year_level' => '2',
        'block' => 'B',
    ]);

    $insertEvent = $db->prepare(
        "INSERT INTO events
            (public_id, name, event_date, start_time, end_time, venue, event_type,
             event_category, semester, target_department, attendance_type, status, created_by)
         VALUES
            (:public_id, :name, :event_date, :start_time, :end_time, 'Browser Room', :event_type,
             'minor', 'N/A', :target_department, :attendance_type, :status, :created_by)"
    );

    $events = [];
    $eventRows = [
        ['BRW4PT', 'Browser Four Point Event', '-1 day', 'mandatory', 'School of Nursing', 'four_point'],
        ['BRWOPT', 'Browser Optional Event', '-2 days', 'optional', 'School of Nursing', 'single'],
        ['BRWABS1', 'Browser Absence One', '-3 days', 'mandatory', 'School of Nursing', 'single'],
        ['BRWABS2', 'Browser Absence Two', '-4 days', 'mandatory', 'School of Nursing', 'single'],
        ['BRWABS3', 'Browser Absence Three', '-5 days', 'mandatory', 'School of Nursing', 'single'],
        ['BRWABS4', 'Browser Absence Four', '-6 days', 'mandatory', 'School of Nursing', 'single'],
        ['BRWOTH', 'Browser Other Department Event', '-7 days', 'mandatory', 'School of Computer Studies', 'single'],
    ];

    foreach ($eventRows as [$publicId, $name, $offset, $eventType, $target, $attendanceType]) {
        $insertEvent->execute([
            'public_id' => $publicId,
            'name' => $name,
            'event_date' => date('Y-m-d', strtotime($offset)),
            'start_time' => '08:00',
            'end_time' => '17:00',
            'event_type' => $eventType,
            'target_department' => $target,
            'attendance_type' => $attendanceType,
            'status' => 'completed',
            'created_by' => $adminId,
        ]);
        $events[$publicId] = (int) $db->lastInsertId();
    }

    // A live event so the kiosk scanner can be exercised. The kiosk only
    // enables scanning inside the check-in window, which every event above is
    // deliberately outside of. The window opens slightly in the past so the
    // test never races the clock.
    $insertEvent->execute([
        'public_id' => 'BRWLIVE',
        'name' => 'Browser Live Event',
        'event_date' => date('Y-m-d'),
        'start_time' => date('H:i', strtotime('-5 minutes')),
        'end_time' => '23:59',
        'event_type' => 'mandatory',
        'target_department' => 'School of Nursing',
        'attendance_type' => 'single',
        'status' => 'scheduled',
        'created_by' => $adminId,
    ]);
    $events['BRWLIVE'] = (int) $db->lastInsertId();

    $eventDate = date('Y-m-d', strtotime('-1 day'));
    $insertAttendance = $db->prepare(
        'INSERT INTO attendance_records
            (event_id, student_id, check_in_time, check_out_time, verification_method, scan_number)
         VALUES (:event_id, :student_id, :check_in_time, :check_out_time, :method, :scan_number)'
    );
    $insertAttendance->execute([
        'event_id' => $events['BRW4PT'],
        'student_id' => $studentId,
        'check_in_time' => $eventDate . ' 08:00:00',
        'check_out_time' => $eventDate . ' 12:00:00',
        'method' => 'manual',
        'scan_number' => 2,
    ]);
    $insertAttendance->execute([
        'event_id' => $events['BRW4PT'],
        'student_id' => $studentId,
        'check_in_time' => $eventDate . ' 13:00:00',
        'check_out_time' => $eventDate . ' 17:00:00',
        'method' => 'manual',
        'scan_number' => 4,
    ]);

    $db->prepare(
        "INSERT INTO attendance_correction_requests
            (student_id, event_id, requested_check_in_time, reason, status)
         VALUES (:student_id, :event_id, :requested_check_in_time, :reason, 'pending')"
    )->execute([
        'student_id' => $studentId,
        'event_id' => $events['BRW4PT'],
        'requested_check_in_time' => $eventDate . ' 08:05:00',
        'reason' => 'Browser fixture correction',
    ]);

    return [
        'adminId' => $adminId,
        'studentId' => $studentId,
        'events' => $events,
        'correctionId' => (int) $db->lastInsertId(),
    ];
}

$action = $argv[1] ?? '';
$db = get_db();
$db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

try {
    if ($action === 'seed') {
        echo json_encode(browserFixtureSeed($db), JSON_THROW_ON_ERROR), "\n";
        exit(0);
    }

    if ($action === 'cleanup') {
        echo json_encode(browserFixtureCleanup($db), JSON_THROW_ON_ERROR), "\n";
        exit(0);
    }

    fwrite(STDERR, "Usage: php tools/browser-fixtures.php seed|cleanup\n");
    exit(2);
} catch (Throwable $error) {
    fwrite(STDERR, $error->getMessage() . "\n");
    exit(1);
}
