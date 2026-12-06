<?php

declare(strict_types=1);

namespace Attendly;

use PDO;

/**
 * Progressive lockout for failed password attempts, per account.
 *
 * The first FREE_ATTEMPTS failures are free. After that each failure locks the
 * account for BASE_SECONDS * 2^(n - FREE_ATTEMPTS), capped at MAX_LOCK_SECONDS.
 * A successful login clears the record. Recording is a single upsert, so
 * concurrent failures cannot undercount the way a read-then-write would.
 */
final class LoginThrottle
{
    private const FREE_ATTEMPTS = 5;
    private const BASE_SECONDS = 30;
    private const MAX_LOCK_SECONDS = 3600;

    public function __construct(private PDO $db)
    {
    }

    /**
     * Refuse the attempt with 429 if the account is currently locked.
     */
    public function assertNotLocked(string $email): void
    {
        $stmt = $this->db->prepare(
            'SELECT TIMESTAMPDIFF(SECOND, NOW(), locked_until) FROM login_failures
             WHERE subject_hash = :h AND locked_until > NOW()'
        );
        $stmt->execute(['h' => $this->subject($email)]);
        $remaining = $stmt->fetchColumn();

        if ($remaining !== false) {
            $seconds = max(1, (int) $remaining);
            header('Retry-After: ' . $seconds);
            Response::fail(
                'rate_limited',
                'Too many failed sign-in attempts. Try again in ' . $seconds . ' seconds.',
                429
            );
        }
    }

    /**
     * Count one failed password attempt and lock the account if it crosses the threshold.
     */
    public function recordFailure(string $email): void
    {
        // MariaDB evaluates ON DUPLICATE KEY UPDATE assignments left to right,
        // so locked_until is computed from the pre-increment failure_count.
        $sql = 'INSERT INTO login_failures (subject_hash, failure_count, locked_until, updated_at)
                VALUES (:h, 1, NULL, NOW())
                ON DUPLICATE KEY UPDATE
                    locked_until = IF(failure_count + 1 >= :free_a,
                        DATE_ADD(NOW(), INTERVAL LEAST(' . self::MAX_LOCK_SECONDS . ',
                            ' . self::BASE_SECONDS . ' * POW(2, GREATEST(0, failure_count + 1 - :free_b))) SECOND),
                        NULL),
                    failure_count = failure_count + 1,
                    updated_at = NOW()';
        $stmt = $this->db->prepare($sql);
        $stmt->execute([
            'h' => $this->subject($email),
            'free_a' => self::FREE_ATTEMPTS,
            'free_b' => self::FREE_ATTEMPTS,
        ]);

        // Prune stale rows occasionally; no scheduler dependency.
        if (random_int(1, 100) === 1) {
            $this->db->exec('DELETE FROM login_failures WHERE updated_at < DATE_SUB(NOW(), INTERVAL 1 DAY) LIMIT 500');
        }
    }

    /**
     * Forget past failures after a successful password check.
     */
    public function clear(string $email): void
    {
        $stmt = $this->db->prepare('DELETE FROM login_failures WHERE subject_hash = :h');
        $stmt->execute(['h' => $this->subject($email)]);
    }

    private function subject(string $email): string
    {
        return hash('sha256', 'login-account' . "\0" . strtolower(trim($email)));
    }
}
