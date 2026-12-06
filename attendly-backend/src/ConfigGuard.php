<?php
/**
 * ATTENDLY – Configuration guard
 *
 * Security-critical secrets must come from the environment. This guard runs
 * at bootstrap and refuses to serve a request when a secret is missing, too
 * short, or equal to a value that is public, documented, or previously
 * committed to the repository. It never edits config.php; it only inspects
 * the array the loader already produced.
 */

declare(strict_types=1);

namespace Attendly;

final class ConfigGuard
{
    /** Minimum length for shared secrets (HMAC and matching-service keys). */
    private const MIN_SECRET_LENGTH = 32;

    /**
     * Values that must never be accepted at runtime. Includes the documented
     * development key, the placeholder shipped in config.example.php, and the
     * literals that were previously hardcoded in config.php (now leaked).
     */
    private const KNOWN_BAD_SECRETS = [
        'attendly-dev-key',
        'seass-defense-2026',
        '1e79e518fa3cef81ef7921b8b0d50866c9414c950e05d45b91fc675a102242a4',
        // ✅ FIX: Add current test defaults from config.php
        'test-matching-key-12345678901234567890',
        'test-qr-hmac-secret-12345678901234567890',
        // Fallback that used to ship inside config.php for the SOAP service.
        'attendly-secret-soap-token-2026',
    ];

    /**
     * @param array<string,mixed> $config the assembled config array
     * @throws \RuntimeException naming the offending environment variable
     */
    public static function assertSecure(array $config): void
    {
        $problems = [];

        self::checkSecret(
            $problems,
            'MATCHING_KEY',
            (string) ($config['matching']['key'] ?? '')
        );

        self::checkSecret(
            $problems,
            'QR_HMAC_SECRET',
            (string) ($config['qr_hmac_secret'] ?? '')
        );

        self::checkSecret(
            $problems,
            'ATTENDLY_SOAP_TOKEN',
            (string) ($config['soap_api_token'] ?? '')
        );

        // SMTP is allowed to be unset during local development: the mailer
        // skips @example.test recipients and a missing password only fails
        // when a real message is sent. Outside development it is required.
        $environment = (string) ($config['app']['env'] ?? 'development');
        if ($environment !== 'development') {
            $smtpPass = trim((string) ($config['smtp_pass'] ?? ''));
            if ($smtpPass === '') {
                $problems[] = 'SMTP_PASS is not set but app.env is "' . $environment . '".';
            }
        }

        if ($problems !== []) {
            throw new \RuntimeException(
                'Insecure configuration: ' . implode(' ', $problems)
            );
        }
    }

    /**
     * @param list<string> $problems
     */
    private static function checkSecret(array &$problems, string $name, string $value): void
    {
        $value = trim($value);

        if ($value === '') {
            $problems[] = $name . ' is not set. Export it in the environment before starting the API.';
            return;
        }

        foreach (self::KNOWN_BAD_SECRETS as $bad) {
            if (hash_equals($bad, $value)) {
                $problems[] = $name . ' is a public, documented, or previously leaked value. Rotate it and set a new random value.';
                return;
            }
        }

        if (str_starts_with($value, 'change-this') || str_starts_with($value, 'test-')) {
            $problems[] = $name . ' still contains an example or test placeholder.';
            return;
        }

        if (strlen($value) < self::MIN_SECRET_LENGTH) {
            $problems[] = $name . ' must be at least ' . self::MIN_SECRET_LENGTH . ' characters.';
        }
    }
}
