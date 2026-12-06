<?php
/**
 * ATTENDLY — Queue Worker
 *
 * Long-running process that drains the async job queue. The queue is
 * stored in a separate SQLite database (attendly-backend/queue.sqlite)
 * so the system demonstrates two data stores: MySQL for core business
 * data and SQLite for the asynchronous job queue.
 *
 * Usage:  php worker.php            (runs until killed)
 */

declare(strict_types=1);

require_once __DIR__ . '/config/db.php';
require_once __DIR__ . '/config/config.php';
require_once __DIR__ . '/src/Repository.php';

use Attendly\Repository;

/** Seconds a claimed job may stay in 'processing' before another poll reclaims it. */
const STALE_AFTER_SECONDS = 300;

/** Attempts after which a repeatedly reclaimed job is recorded as failed. */
const MAX_ATTEMPTS = 5;

function out(string $msg): void
{
    fwrite(STDOUT, $msg . PHP_EOL);
}

function getQueueDb(): PDO
{
    static $pdo = null;
    if ($pdo !== null) {
        return $pdo;
    }

    $path = __DIR__ . '/queue.sqlite';
    $pdo = new PDO('sqlite:' . $path);
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);

    // The schema is applied by scripts/init-queue.php. Creating it here as
    // well would mean two places own the table definition, and a change to one
    // silently diverges from the other.
    $hasTable = $pdo->query(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'job_queue'"
    )->fetchColumn();
    if ($hasTable === false) {
        throw new RuntimeException('job_queue table is missing; run: php scripts/init-queue.php');
    }

    return $pdo;
}

function dequeueJob(PDO $db): ?array
{
    $db->beginTransaction();
    $stmt = $db->prepare(
        "SELECT id, job_type, payload FROM job_queue
         WHERE status = 'pending'
         ORDER BY created_at ASC, id ASC
         LIMIT 1"
    );
    $stmt->execute();
    $job = $stmt->fetch();

    if ($job === false) {
        $db->commit();
        return null;
    }

    $update = $db->prepare(
        "UPDATE job_queue
            SET status = 'processing', attempts = attempts + 1,
                processing_since = datetime('now')
          WHERE id = :id AND status = 'pending'"
    );
    $update->execute(['id' => $job['id']]);
    $db->commit();

    // Another worker claimed the row between the SELECT and this UPDATE.
    if ($update->rowCount() === 0) {
        return null;
    }

    return $job;
}

/**
 * Return jobs abandoned in 'processing' by a worker that stopped mid-job.
 *
 * The claim timestamp is a lease. When it expires the job is retried, unless
 * it has already used up MAX_ATTEMPTS — a job that keeps killing its worker
 * must reach a final state instead of looping forever.
 *
 * The lease therefore has to be longer than the slowest job; a job that runs
 * longer than STALE_AFTER_SECONDS would be picked up a second time.
 */
function reclaimStaleJobs(PDO $db): int
{
    $cutoff = '-' . STALE_AFTER_SECONDS . ' seconds';
    $reclaimed = 0;

    $exhausted = $db->prepare(
        "UPDATE job_queue
            SET status = 'failed', processing_since = NULL
          WHERE status = 'processing'
            AND (processing_since IS NULL OR processing_since < datetime('now', :cutoff))
            AND attempts >= :max_attempts"
    );
    $exhausted->execute(['cutoff' => $cutoff, 'max_attempts' => MAX_ATTEMPTS]);
    $reclaimed += $exhausted->rowCount();

    $retry = $db->prepare(
        "UPDATE job_queue
            SET status = 'pending', processing_since = NULL
          WHERE status = 'processing'
            AND (processing_since IS NULL OR processing_since < datetime('now', :cutoff))
            AND attempts < :max_attempts"
    );
    $retry->execute(['cutoff' => $cutoff, 'max_attempts' => MAX_ATTEMPTS]);
    $reclaimed += $retry->rowCount();

    return $reclaimed;
}

function completeJob(PDO $db, int $id, string $status): void
{
    $stmt = $db->prepare(
        "UPDATE job_queue SET status = :status, processing_since = NULL WHERE id = :id"
    );
    $stmt->execute(['status' => $status, 'id' => $id]);
}

function processJob(PDO $mysql, array $job): bool
{
    $jobType = $job['job_type'];
    $payload = json_decode($job['payload'], true);

    if (!is_array($payload)) {
        fwrite(STDERR, "[worker] ERROR: malformed payload for job {$job['id']}\n");
        return false;
    }

    if ($jobType === 'attendance_correction_request') {
        $correctionId = $payload['correction_request_id'] ?? null;
        $studentId    = $payload['student_id'] ?? null;

        if ($correctionId === null || $studentId === null) {
            fwrite(STDERR, "[worker] ERROR: incomplete payload for job {$job['id']}\n");
            return false;
        }

        try {
            // 1. Write audit log entry indicating a correction request was processed
            $mysql->beginTransaction();
            $stmt = $mysql->prepare(
                'INSERT INTO audit_logs (user_id, action, table_name, record_id, old_values, new_values, ip_address, user_agent)
                 VALUES (:user_id, :action, :table_name, :record_id, :old_values, :new_values, :ip_address, :user_agent)'
            );
            $stmt->execute([
                'user_id'     => null,
                // audit_logs.action is ENUM('create','update','delete'); the
                // worker records the queued request as an update.
                'action'      => 'update',
                'table_name'  => 'attendance_correction_requests',
                'record_id'   => $correctionId,
                'old_values'  => null,
                'new_values'  => json_encode(['correction_id' => $correctionId, 'student_id' => $studentId, 'status' => 'processed']),
                'ip_address'  => null,
                'user_agent'  => null,
            ]);

            // 2. Insert a notification for each active SSC staff member. The
            // notifications.user_id column is NOT NULL and references users,
            // so one row per recipient is required.
            $stmt = $mysql->prepare(
                "INSERT INTO notifications (user_id, type, message, related_entity_type, related_entity_id)
                 SELECT u.id, :type, :message, 'attendance_correction_request', :correction_id
                 FROM users u
                 WHERE u.status = 'active'
                   AND u.role IN ('administrator', 'ssc_officer')"
            );
            $stmt->execute([
                'message'       => 'Attendance correction request #'.$correctionId.' submitted for review by student ID '.$studentId,
                'type'          => 'attendance_correction_request',
                'correction_id' => $correctionId,
            ]);
            $mysql->commit();

            out("Processed job {$job['id']} (attendance_correction_request)");
            return true;
        } catch (Throwable $e) {
            fwrite(STDERR, "[worker] ERROR processing job {$job['id']}: " . $e->getMessage() . "\n");
            if ($mysql->inTransaction()) {
                $mysql->rollBack();
            }
            return false;
        }
    }

    out("Job {$job['id']}: unknown job type '{$jobType}'");
    return false;
}

try {
    $queue = getQueueDb();
    $mysql = get_db(); // MySQL connection for audit_logs and notifications
} catch (Throwable $e) {
    fwrite(STDERR, "ERROR: could not open database connection.\n" . $e->getMessage() . "\n");
    exit(1);
}

out('Worker started. Polling SQLite queue for pending jobs...');

while (true) {
    $job = null;
    try {
        $reclaimed = reclaimStaleJobs($queue);
        if ($reclaimed > 0) {
            out("Reclaimed {$reclaimed} job(s) left in 'processing' by a stopped worker.");
        }

        $job = dequeueJob($queue);
        if ($job === null) {
            sleep(2);
            continue;
        }

        $ok = processJob($mysql, $job);
        completeJob($queue, (int) $job['id'], $ok ? 'completed' : 'failed');
    } catch (Throwable $e) {
        if ($queue->inTransaction()) {
            $queue->rollBack();
        }
        // A job that throws must not stay "processing" forever: nothing would
        // ever pick it up again. Mark it failed so its outcome is final.
        if (is_array($job)) {
            try {
                completeJob($queue, (int) $job['id'], 'failed');
            } catch (Throwable) {
                // Leave the row for the next iteration rather than crash here.
            }
        }
        out("Error: " . $e->getMessage());
        sleep(2);
    }
}