<?php

declare(strict_types=1);

/**
 * Pending-registration verification regression test.
 *
 * Proves that:
 *   - re-registering a pending email only reissues the OTP (password, display
 *     name and student profile stay untouched);
 *   - approval is refused with email_not_verified until the OTP is entered;
 *   - approval succeeds after verification;
 *   - a student ID claimed by another email still returns duplicate_student_id.
 *
 * Failure responses call Response::fail(), which exits the process, so those
 * assertions run in an isolated probe subprocess of this same file. All data
 * uses @example.test addresses so the mailer never sends a real message.
 *
 * Run: php tools/pending-verification.test.php
 */

require __DIR__ . '/../attendly-backend/config/db.php';
require __DIR__ . '/../attendly-backend/src/Response.php';
require __DIR__ . '/../attendly-backend/src/Validator.php';
require __DIR__ . '/../attendly-backend/src/ProgramCatalog.php';
require __DIR__ . '/../attendly-backend/src/PublicIdGenerator.php';
require __DIR__ . '/../attendly-backend/src/Auth.php';
require __DIR__ . '/../attendly-backend/src/Mailer.php';
require __DIR__ . '/../attendly-backend/src/Repository.php';

use Attendly\Repository;

/**
 * Probe mode: run one repository call in a fresh process and let Response::fail
 * write its JSON envelope. The parent test parses that output.
 */
if (($argv[1] ?? '') === '--probe') {
    $payload = json_decode((string) stream_get_contents(STDIN), true);
    if (!is_array($payload)) {
        fwrite(STDERR, "Invalid probe payload.\n");
        exit(2);
    }

    $config = require __DIR__ . '/../attendly-backend/config/config.php';
    $repo = new Repository(get_db(), $config);

    switch ($argv[2] ?? '') {
        case 'approve':
            $repo->updateUserStatus(
                (int) $payload['userId'],
                'active',
                ['id' => (int) $payload['actorId'], 'role' => 'administrator']
            );
            fwrite(STDOUT, json_encode(['ok' => true]));
            exit(0);

        case 'duplicate-id':
            $result = $repo->registerStudent($payload['input']);
            fwrite(STDOUT, json_encode(['ok' => true, 'result' => $result]));
            exit(0);
    }

    fwrite(STDERR, "Unknown probe mode.\n");
    exit(2);
}

error_reporting(E_ALL);
set_error_handler(static function (int $severity, string $message, string $file, int $line): void {
    throw new ErrorException($message, 0, $severity, $file, $line);
});

$config = require __DIR__ . '/../attendly-backend/config/config.php';
$db = get_db();
$repo = new Repository($db, $config);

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
 * @param array<string,mixed> $payload
 * @return array<string,mixed> decoded JSON from the probe
 */
function run_probe(string $mode, array $payload): array
{
    $command = escapeshellarg(PHP_BINARY) . ' '
        . escapeshellarg(__FILE__) . ' --probe ' . escapeshellarg($mode);

    $descriptors = [
        0 => ['pipe', 'r'],
        1 => ['pipe', 'w'],
        2 => ['pipe', 'w'],
    ];
    $process = proc_open($command, $descriptors, $pipes);
    if (!is_resource($process)) {
        throw new RuntimeException('Could not start the probe process.');
    }

    fwrite($pipes[0], json_encode($payload));
    fclose($pipes[0]);
    $stdout = (string) stream_get_contents($pipes[1]);
    fclose($pipes[1]);
    $stderr = (string) stream_get_contents($pipes[2]);
    fclose($pipes[2]);
    proc_close($process);

    foreach (array_reverse(preg_split('/\R/', trim($stdout)) ?: []) as $line) {
        $decoded = json_decode(trim($line), true);
        if (is_array($decoded)) {
            return $decoded;
        }
    }

    throw new RuntimeException('Probe returned no JSON. stdout: ' . trim($stdout) . ' stderr: ' . trim($stderr));
}

function unique_student_id(PDO $db, string $year = '2031'): string
{
    $exists = $db->prepare('SELECT 1 FROM students WHERE student_id_number = :id LIMIT 1');
    do {
        $candidate = $year . '-' . str_pad((string) random_int(0, 99999), 5, '0', STR_PAD_LEFT);
        $exists->execute(['id' => $candidate]);
    } while ($exists->fetchColumn() !== false);
    return $candidate;
}

$prefix = 'pending.verify.' . bin2hex(random_bytes(4));
$email = $prefix . '@example.test';
$otherEmail = $prefix . '.other@example.test';
$userId = null;

$cleanup = static function () use ($db, $prefix): void {
    $stmt = $db->prepare("DELETE FROM users WHERE email LIKE :pattern");
    $stmt->execute(['pattern' => $prefix . '%']);
};
$cleanup();

fwrite(STDOUT, "pending-verification.test.php\n");

try {
    $adminId = (int) $db->query(
        "SELECT id FROM users WHERE role = 'administrator' AND status = 'active' ORDER BY id LIMIT 1"
    )->fetchColumn();
    if ($adminId <= 0) {
        throw new RuntimeException('No active administrator row is available to act as the approver.');
    }

    $studentId = unique_student_id($db);
    $input = [
        'firstName'       => 'Alpha',
        'middleName'      => 'Middle',
        'lastName'        => 'Tester',
        'studentIdNumber' => $studentId,
        'email'           => $email,
        'password'        => 'Verify1!abcd',
        'program'         => 'BSIT',
        'yearLevel'       => '2',
    ];

    $created = $repo->registerStudent($input);
    $userId = (int) ($created['id'] ?? 0);
    check('pending registration is created', ($created['ok'] ?? false) === true && $userId > 0);

    $snapshotStmt = $db->prepare(
        'SELECT u.password_hash, u.display_name, u.email_verified_at,
                s.student_id_number, s.first_name, s.middle_name, s.last_name
           FROM users u
           JOIN students s ON s.user_id = u.id
          WHERE u.id = :id'
    );
    $snapshotStmt->execute(['id' => $userId]);
    $before = $snapshotStmt->fetch(PDO::FETCH_ASSOC);
    check('new pending account starts unverified', ($before['email_verified_at'] ?? null) === null);

    // A second signup for the same email presents different credentials,
    // profile and a fresh (free) student ID. None of it may be stored.
    $retryId = unique_student_id($db);
    $second = $repo->registerStudent([
        'firstName'       => 'Changed',
        'middleName'      => 'Hijack',
        'lastName'        => 'Person',
        'studentIdNumber' => $retryId,
        'email'           => $email,
        'password'        => 'Hijack2!wxyz',
        'program'         => 'BSN',
        'yearLevel'       => '4',
    ]);
    check('re-registering a pending email reports success', ($second['ok'] ?? false) === true);
    check('re-registering keeps the same account id', (int) ($second['id'] ?? 0) === $userId);

    $snapshotStmt->execute(['id' => $userId]);
    $after = $snapshotStmt->fetch(PDO::FETCH_ASSOC);
    check('password hash is not replaced', $after['password_hash'] === $before['password_hash']);
    check('display name is not replaced', $after['display_name'] === $before['display_name']);
    check(
        'student profile is not replaced',
        $after['student_id_number'] === $before['student_id_number']
        && $after['first_name'] === $before['first_name']
        && $after['middle_name'] === $before['middle_name']
        && $after['last_name'] === $before['last_name'],
        json_encode($after)
    );

    $unverifiedApproval = run_probe('approve', ['userId' => $userId, 'actorId' => $adminId]);
    check(
        'approving an unverified student returns email_not_verified',
        ($unverifiedApproval['error']['code'] ?? '') === 'email_not_verified',
        json_encode($unverifiedApproval)
    );

    $otpStmt = $db->prepare('SELECT email_otp FROM users WHERE id = :id');
    $otpStmt->execute(['id' => $userId]);
    $otp = (string) $otpStmt->fetchColumn();
    check('a fresh OTP was issued on resend', preg_match('/^\d{6}$/', $otp) === 1);

    $verified = $repo->verifyOtp($email, $otp);
    check('OTP verification succeeds', ($verified['ok'] ?? false) === true);

    $verifiedAt = $db->prepare('SELECT email_verified_at FROM users WHERE id = :id');
    $verifiedAt->execute(['id' => $userId]);
    check('verification timestamp is stored', $verifiedAt->fetchColumn() !== null);

    $approved = run_probe('approve', ['userId' => $userId, 'actorId' => $adminId]);
    check('approving a verified student succeeds', ($approved['ok'] ?? false) === true, json_encode($approved));

    $statusStmt = $db->prepare('SELECT status, email_verified_at FROM users WHERE id = :id');
    $statusStmt->execute(['id' => $userId]);
    $approvedRow = $statusStmt->fetch(PDO::FETCH_ASSOC);
    check('verified student becomes active', ($approvedRow['status'] ?? '') === 'active');

    $listed = $repo->listUsers(['id' => $adminId, 'role' => 'administrator'], null, 'student');
    $listedRow = null;
    foreach ($listed as $row) {
        if ((int) $row['id'] === $userId) {
            $listedRow = $row;
            break;
        }
    }
    check(
        'listUsers exposes emailVerified for the approved student',
        $listedRow !== null && ($listedRow['emailVerified'] ?? null) === true
    );

    $duplicate = run_probe('duplicate-id', [
        'input' => [
            'firstName'       => 'Other',
            'lastName'        => 'Person',
            'studentIdNumber' => $studentId,
            'email'           => $otherEmail,
            'password'        => 'Other3!mnop',
            'program'         => 'BSIT',
            'yearLevel'       => '1',
        ],
    ]);
    check(
        'reusing a student ID with a different email returns duplicate_student_id',
        ($duplicate['error']['code'] ?? '') === 'duplicate_student_id',
        json_encode($duplicate)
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

fwrite(STDOUT, "\n{$passed} pending-verification assertions passed, {$failed} FAILED.\n");
if ($failed > 0) {
    exit(1);
}
