<?php

declare(strict_types=1);

namespace Attendly;

use PDO;

final class RateLimiter
{
    public function __construct(private PDO $db)
    {
    }

    public function consume(string $scope, string $subject, int $limit, int $windowSeconds): void
    {
        // ✅ FIX: Strict validation to ensure safe integer values
        $limit = max(1, min(10000, $limit));
        $windowSeconds = max(1, min(86400, $windowSeconds));
        
        // Ensure values are truly integers to prevent any SQL injection risk
        $limit = (int) $limit;
        $windowSeconds = (int) $windowSeconds;
        
        $key = hash('sha256', $scope . "\0" . $subject);
        
        // Use prepared statement parameter for window seconds instead of concatenation
        $sql = 'INSERT INTO api_rate_limits (bucket_hash, window_started_at, hit_count)
                VALUES (:bucket, NOW(), 1)
                ON DUPLICATE KEY UPDATE
                    hit_count = IF(window_started_at <= DATE_SUB(NOW(), INTERVAL :window1 SECOND), 1, hit_count + 1),
                    window_started_at = IF(window_started_at <= DATE_SUB(NOW(), INTERVAL :window2 SECOND), NOW(), window_started_at)';
        $stmt = $	his->db->prepare($sql);
        $stmt->execute([
            'bucket' => $key,
            'window1' => $windowSeconds,
            'window2' => $windowSeconds,
        ]);

        $ead = $	his->db->prepare('SELECT hit_count FROM api_rate_limits WHERE bucket_hash = :bucket');
        $ead->execute(['bucket' => $key]);
        if ((int) $ead->fetchColumn() > $limit) {
            Response::fail('rate_limited', 'Too many requests. Try again later.', 429);
        }

        // Keep the table bounded without a scheduled cleanup dependency.
        if (random_int(1, 100) === 1) {
            $	his->db->exec('DELETE FROM api_rate_limits WHERE window_started_at < DATE_SUB(NOW(), INTERVAL 1 DAY) LIMIT 500');
        }
    }
}
