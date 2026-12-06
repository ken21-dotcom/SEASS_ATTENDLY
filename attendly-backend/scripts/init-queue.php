<?php
/**
 * ATTENDLY — Create the SQLite job queue schema
 *
 * CLI:  php scripts/init-queue.php
 *
 * The queue used to create its table on every boot from inside
 * Repository::getQueueDb() and worker.php. Schema changes belong in a setup
 * step, so both now only open the file and fail with a clear message when the
 * table is missing. Run this once after cloning, and again after any change to
 * db/queue-schema.sql.
 */

declare(strict_types=1);

$path   = __DIR__ . '/../queue.sqlite';
$schema = __DIR__ . '/../db/queue-schema.sql';

if (!is_file($schema)) {
    fwrite(STDERR, "ERROR: schema file not found: db/queue-schema.sql\n");
    exit(1);
}

$sql = file_get_contents($schema);
if ($sql === false) {
    fwrite(STDERR, "ERROR: could not read db/queue-schema.sql\n");
    exit(1);
}

try {
    $pdo = new PDO('sqlite:' . $path);
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->exec($sql);

    // CREATE TABLE IF NOT EXISTS cannot add a column to a queue that already
    // exists, so an older queue.sqlite is brought up to date here. Both the
    // ALTER and the CREATE are idempotent, so re-running stays harmless.
    $columns = $pdo->query('PRAGMA table_info(job_queue)')->fetchAll(PDO::FETCH_COLUMN, 1);
    if (!in_array('processing_since', $columns, true)) {
        $pdo->exec('ALTER TABLE job_queue ADD COLUMN processing_since TEXT');
        $columns = $pdo->query('PRAGMA table_info(job_queue)')->fetchAll(PDO::FETCH_COLUMN, 1);
    }

    $tables = $pdo->query(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'job_queue'"
    )->fetchColumn();
    $indexes = $pdo->query(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_job_queue_status'"
    )->fetchColumn();
} catch (Throwable $e) {
    fwrite(STDERR, "ERROR: could not prepare the queue database.\n" . $e->getMessage() . "\n");
    exit(1);
}

if ($tables === false) {
    fwrite(STDERR, "ERROR: job_queue table is still missing after applying the schema.\n");
    exit(1);
}

fwrite(STDOUT, 'Queue ready: ' . $path . PHP_EOL);
fwrite(STDOUT, '  table job_queue: ok' . PHP_EOL);
fwrite(STDOUT, '  column processing_since: ' . (in_array('processing_since', $columns, true) ? 'ok' : 'MISSING') . PHP_EOL);
fwrite(STDOUT, '  index idx_job_queue_status: ' . ($indexes === false ? 'MISSING' : 'ok') . PHP_EOL);
exit($indexes === false ? 1 : 0);
