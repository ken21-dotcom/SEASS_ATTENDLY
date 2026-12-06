<?php
/**
 * ATTENDLY — Configuration
 * Copy this file to config.php and fill in your values.
 * config.php is gitignored and never committed.
 */

return [

    // ─── Database ───────────────────────────────────────────────
    'db' => [
        'host'    => '127.0.0.1',
        'port'    => 3306,
        'dbname'  => 'attendly_seass_db',
        'user'    => 'attendly_app',
        'password'=> 'attendly_pass',
        'charset' => 'utf8mb4',
    ],

    // Used only by `php db/migrate.php`, never by web requests.
    'migration_db' => [
        'user' => 'attendly_migrator',
        'password' => 'attendly_migrate_pass',
    ],

    // ─── Session ────────────────────────────────────────────────
    'session' => [
        'cookie_name'  => 'attendly_sid',
        'cookie_httponly' => true,
        'cookie_secure'  => false,   // true in production (HTTPS)
        'cookie_samesite' => 'Lax',
        'ttl_hours'    => 8,
    ],

    // ─── CORS ───────────────────────────────────────────────────
    // Allowed origin for cross-origin requests (set to the frontend URL).
    // The documented dev setup serves the frontend on :5173 and the API on
    // :8000, so this must be true locally. Turn it off when the frontend and
    // API share an origin in production.
    // Add your phone's current LAN IP here when testing on mobile.
    'cors' => [
        'allowed_origins' => [
            'http://localhost:5173',
            'http://192.168.254.110:5173',
            'http://192.168.100.64:5173',
        ],
        'dev_allow_cors' => true,
    ],

    // ─── App ────────────────────────────────────────────────────
    'app' => [
        'env' => 'development',   // 'development' or 'production'
        // URL prefix the API is mounted under. The front controller strips
        // this from REQUEST_URI before routing, and js/api.js must be
        // pointed at <backend>/<prefix> (e.g. http://localhost:8000/api).
        'api_prefix' => '/api',
        // Reverse proxies whose X-Forwarded-Proto header may be trusted, as
        // exact IP addresses (for example ['127.0.0.1'] behind nginx). Left
        // empty, the header is ignored and a client cannot claim HTTPS by
        // sending it. Production mode refuses plain HTTP either way.
        'trusted_proxies' => [],
    ],

    // ─── Tunables ───────────────────────────────────────────────
    // Shared defaults for attendance check-in and check-out windows.
    'tunables' => [
        'timezone' => 'Asia/Manila',
        'late_grace_minutes' => 15,
        'checkin_open_minutes_before' => 30,
        'checkin_close_minutes_after' => 360,
        // Fallbacks used when an event has no per-event check-out offsets.
        'checkout_open_minutes_before_end' => 60,
        'checkout_close_minutes_after_end' => 60,
    ],

    // ─── Integration Tokens ───────────────────────────────────────
    // It authenticates requests to the attendance SOAP service. Export it as
    // ATTENDLY_SOAP_TOKEN; it must be at least 32 characters and must not be
    // a placeholder, or ConfigGuard refuses to boot the API.
    'soap_api_token' => getenv('ATTENDLY_SOAP_TOKEN') ?: '',

    // Secret for the retired QR flow. ConfigGuard still requires it, and it
    // must come from the environment rather than a committed default.
    'qr_hmac_secret' => getenv('QR_HMAC_SECRET') ?: '',

    // ─── Fingerprint matching service ─────────────────────────────
    // Local SourceAFIS service in tools/matching-service. MATCHING_KEY is
    // read from the environment first, then this file; both sides must use
    // the same value. The service listens on 127.0.0.1:8090 only.
    // threshold is the 1:1 kiosk verification score (30). Enrollment's 1:N
    // duplicate check keeps its own Java-side threshold of 40.
    'matching' => [
        'url' => 'http://127.0.0.1:8090',
        'key' => getenv('MATCHING_KEY') ?: '',
        'threshold' => 30,
        'timeout_seconds' => 5,
    ],

    // ─── OpenWeatherMap API ──────────────────────────────────────
    // Third-party weather API. Set weather_api_key in config.php (gitignored).
    // The key is read via getenv('OPENWEATHER_API_KEY') with a fallback empty string.
    'weather_api_key' => getenv('OPENWEATHER_API_KEY') ?: '',
    'weather_api_url' => 'https://api.openweathermap.org/data/2.5/weather',

    // ─── Email (SMTP) ──────────────────────────────────────────────
    // Never commit real credentials. config.php is gitignored; this file
    // ships placeholder values only. Gmail SMTP via SSL on port 465.
    // Requires an App Password (not your regular Gmail password) when 2-FA
    // is enabled.
    'smtp_host' => 'smtp.gmail.com',
    'smtp_port' => 465,
    'smtp_user' => 'your-gmail@gmail.com',
    'smtp_pass' => 'your-app-password',
    'email_from' => 'ATTENDLY <your-gmail@gmail.com>',
];
