-- Progressive login lockout state, keyed by SHA-256 of the lowercased email.
-- One row per account that has recent failed password attempts. A successful
-- login deletes the row. Rows are pruned by LoginThrottle once they are stale.
CREATE TABLE IF NOT EXISTS login_failures (
    subject_hash CHAR(64) NOT NULL PRIMARY KEY,
    failure_count INT UNSIGNED NOT NULL DEFAULT 0,
    locked_until DATETIME NULL,
    updated_at DATETIME NOT NULL,
    INDEX idx_login_failures_updated (updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
