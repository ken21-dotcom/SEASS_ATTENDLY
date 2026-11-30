-- SQLite schema for the asynchronous job queue (attendly-backend/queue.sqlite).
--
-- The queue lives in a second data store on purpose: MySQL holds the business
-- data, SQLite holds queued work. Apply this file once with:
--
--     php scripts/init-queue.php
--
-- It is idempotent, so re-running is harmless.

CREATE TABLE IF NOT EXISTS job_queue (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    job_type         TEXT    NOT NULL,
    payload          TEXT    NOT NULL,
    status           TEXT    NOT NULL DEFAULT 'pending',
    attempts         INTEGER NOT NULL DEFAULT 0,
    created_at       TEXT    NOT NULL DEFAULT (datetime('now')),
    -- Lease start for a claimed job. A row left in 'processing' past the lease
    -- is reclaimed, so a worker that dies mid-job cannot strand the work.
    processing_since TEXT
);

-- The worker polls for status = 'pending' ordered by created_at, id. Without
-- this index every poll scans the whole table, which grows without bound.
CREATE INDEX IF NOT EXISTS idx_job_queue_status
    ON job_queue (status, created_at);
