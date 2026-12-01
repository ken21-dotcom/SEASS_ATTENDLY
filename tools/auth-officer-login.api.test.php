<?php
declare(strict_types=1);

/**
 * Phase 3a: Officer login status checks via HTTP API
 * Tests pending/rejected/deactivated/approved officers and staff roles
 * Run: php tools/auth-officer-login.api.test.php
 */

require __DIR__ . '/../attendly-backend/config/db.php';

$root = dirname(__DIR__);
$backend = $root . '/attendly-backend';
$config = require $backend . '/config/config.php';

$db = get_db();
$db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

$pass = 0;
$failures = [];
$baseUrl = '';

function ok(string $name, bool $condition) {
  global $pass, $failures;
  if ($condition) {
    $pass++;
    echo "PASS: $name" . PHP_EOL;
  } else {
    $failures[] = $name;
    echo "FAIL: $name" . PHP_EOL;
  }
}

function free_port(): int {
  $socket = stream_socket_server('tcp://127.0.0.1:0', $errno, $errstr);
  if ($socket === false) {
    throw new RuntimeException('Unable to reserve a local port: ' . $errstr);
  }
  $name = stream_socket_get_name($socket, false);
  fclose($socket);
  return (int) substr((string) strrchr((string) $name, ':'), 1);
}

function response_error(array $response, string $expectedCode): bool {
  $error = $response['body']['error'] ?? null;
  if (!is_array($error)) {
    return false;
  }
  return (string) ($error['code'] ?? '') === $expectedCode;
}

function response_success(array $response): bool {
  return $response['status'] === 200 && isset($response['body']['data']['id']);
}

function http_client(string $method, string $path, ?array $body = null, ?string $cookieJar = null): array {
  global $baseUrl;
  
  $ch = curl_init($baseUrl . $path);
  $headers = [
    'Content-Type: application/json',
    'X-Requested-With: XMLHttpRequest',
  ];
  
  $options = [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HEADER         => true,
    CURLOPT_HTTPHEADER     => $headers,
    CURLOPT_TIMEOUT        => 10,
  ];
  
  if ($cookieJar) {
    $options[CURLOPT_COOKIEJAR]  = $cookieJar;
    $options[CURLOPT_COOKIEFILE] = $cookieJar;
  }
  
  if ($method !== 'GET') {
    $options[CURLOPT_CUSTOMREQUEST] = $method;
  }
  
  if ($body) {
    $options[CURLOPT_POSTFIELDS] = json_encode($body);
  }
  
  curl_setopt_array($ch, $options);
  
  $response = curl_exec($ch);
  if ($response === false) {
    throw new RuntimeException('HTTP request failed: ' . curl_error($ch));
  }
  
  $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
  curl_close($ch);
  
  // Parse response body (skip headers)
  $parts = explode("\r\n\r\n", $response, 2);
  $body = $parts[1] ?? '';
  
  return [
    'status' => $status,
    'body' => json_decode($body, true) ?? []
  ];
}

function create_user(string $email, string $password, string $role, ?string $officerStatus = null): array {
  global $db;
  
  $hash = password_hash($password, PASSWORD_DEFAULT);
  $publicId = uniqid('USR_');
  
  // Clean up if exists
  $db->prepare('DELETE FROM ssc_officers WHERE user_id IN (SELECT id FROM users WHERE email = ?)')->execute([$email]);
  $db->prepare('DELETE FROM users WHERE email = ?')->execute([$email]);
  
  $stmt = $db->prepare(
    'INSERT INTO users (public_id, email, password_hash, role, status, must_change_password) 
     VALUES (?, ?, ?, ?, ?, 0)'
  );
  $stmt->execute([$publicId, $email, $hash, $role, 'active']);
  $userId = (int)$db->lastInsertId();
  
  // If officer, create ssc_officers record
  if ($officerStatus !== null) {
    $stmt = $db->prepare(
      'INSERT INTO ssc_officers (user_id, position, status, organization) 
       VALUES (?, ?, ?, ?)'
    );
    $organization = $role === 'psits_officer' ? 'PSITS' : 'SSC';
    $stmt->execute([$userId, 'Officer', $officerStatus, $organization]);
  }
  
  return ['id' => $userId, 'email' => $email];
}

echo "Phase 3a: Officer Login API Tests\n\n";

$port = free_port();
$baseUrl = 'http://127.0.0.1:' . $port . '/api';

$tempDir = sys_get_temp_dir();
$serverLog = $tempDir . '/attendly-officer-login-test-' . time() . '.log';

// Start API server
$descriptors = [
  0 => ['pipe', 'r'],
  1 => ['file', $serverLog, 'a'],
  2 => ['file', $serverLog, 'a'],
];

$routerScript = 'router.php';

$serverPipes = [];
$server = proc_open(
  [PHP_BINARY, '-d', 'post_max_size=40M', '-d', 'upload_tmp_dir=' . $tempDir, '-S', '127.0.0.1:' . $port, '-t', 'public', $routerScript],
  $descriptors,
  $serverPipes,
  $backend,
  array_merge(getenv(), [
    'MATCHING_URL' => 'http://127.0.0.1:' . free_port(),
    'MATCHING_KEY' => 'attendly-synthetic-test-key-01234567890123456',
    'QR_HMAC_SECRET' => 'attendly-synthetic-qr-secret-012345678901234',
    'ATTENDLY_SOAP_TOKEN' => 'attendly-synthetic-soap-token-012345678901234',
  ])
);

if (!is_resource($server)) {
  echo "Failed to start API server\n";
  exit(1);
}
fclose($serverPipes[0]);

// Wait for API server
$ready = false;
for ($attempt = 0; $attempt < 50; $attempt++) {
  usleep(100000);
  try {
    if (http_client('GET', '/health')['status'] === 200) {
      $ready = true;
      break;
    }
  } catch (Throwable) {
  }
}

if (!$ready) {
  echo "API server did not become ready.\n";
  echo "Server log:\n";
  echo file_get_contents($serverLog);
  echo "\n";
  proc_close($server);
  exit(1);
}

echo "Server started on 127.0.0.1:$port\n\n";

try {
  // Setup: Create test users
  echo "Setting up test users...\n";
  $testPass = 'TestPass123';
  $ts = time();

  $pendingOfficer = create_user("pending-officer-$ts@test.local", $testPass, 'ssc_officer', 'pending');
  $rejectedOfficer = create_user("rejected-officer-$ts@test.local", $testPass, 'ssc_officer', 'rejected');
  $deactivatedOfficer = create_user("deactivated-officer-$ts@test.local", $testPass, 'ssc_officer', 'deactivated');
  $approvedOfficer = create_user("approved-officer-$ts@test.local", $testPass, 'ssc_officer', 'approved');
  $pendingPsitsOfficer = create_user("pending-psits-$ts@test.local", $testPass, 'psits_officer', 'pending');
  $dsaStaff = create_user("dsa-staff-$ts@test.local", $testPass, 'dsa_staff');
  $scsStaff = create_user("scs-staff-$ts@test.local", $testPass, 'scs_staff');

  echo "Created 7 test users\n\n";

  // Tests
  echo "Login Tests:\n";

  // 1. Pending SSC officer blocked
  $jar = tempnam($tempDir, 'phase3a-');
  $response = http_client('POST', '/auth/login', 
    ['email' => $pendingOfficer['email'], 'password' => $testPass], 
    $jar);
  ok("Pending SSC officer blocked (403)", $response['status'] === 403);
  ok("Pending officer error code", response_error($response, 'officer_pending'));
  unlink($jar);

  // 2. Rejected officer blocked
  $jar = tempnam($tempDir, 'phase3a-');
  $response = http_client('POST', '/auth/login', 
    ['email' => $rejectedOfficer['email'], 'password' => $testPass], 
    $jar);
  ok("Rejected officer blocked (403)", $response['status'] === 403);
  ok("Rejected officer error code", response_error($response, 'officer_rejected'));
  unlink($jar);

  // 3. Deactivated officer blocked
  $jar = tempnam($tempDir, 'phase3a-');
  $response = http_client('POST', '/auth/login', 
    ['email' => $deactivatedOfficer['email'], 'password' => $testPass], 
    $jar);
  ok("Deactivated officer blocked (403)", $response['status'] === 403);
  ok("Deactivated officer error code", response_error($response, 'officer_deactivated'));
  unlink($jar);

  // 4. Pending PSITS officer blocked
  $jar = tempnam($tempDir, 'phase3a-');
  $response = http_client('POST', '/auth/login', 
    ['email' => $pendingPsitsOfficer['email'], 'password' => $testPass], 
    $jar);
  ok("Pending PSITS officer blocked (403)", $response['status'] === 403);
  ok("Pending PSITS officer error code", response_error($response, 'officer_pending'));
  unlink($jar);

  // 5. Approved SSC officer logs in
  $jar = tempnam($tempDir, 'phase3a-');
  $response = http_client('POST', '/auth/login', 
    ['email' => $approvedOfficer['email'], 'password' => $testPass], 
    $jar);
  ok("Approved SSC officer logs in (200)", response_success($response));
  ok("Approved officer role is ssc-officer", (string)($response['body']['data']['role'] ?? '') === 'ssc-officer');

  // Verify /auth/me returns correct role
  $meResponse = http_client('GET', '/auth/me', null, $jar);
  ok("Approved officer /auth/me succeeds", $meResponse['status'] === 200);
  ok("Approved officer /auth/me role is ssc-officer", (string)($meResponse['body']['data']['user']['role'] ?? '') === 'ssc-officer');
  unlink($jar);

  // 6. DSA staff logs in (no officer row)
  $jar = tempnam($tempDir, 'phase3a-');
  $response = http_client('POST', '/auth/login', 
    ['email' => $dsaStaff['email'], 'password' => $testPass], 
    $jar);
  ok("DSA staff logs in (200)", response_success($response));
  ok("DSA staff role is dsa-staff", (string)($response['body']['data']['role'] ?? '') === 'dsa-staff');

  // Verify /auth/me returns correct role
  $meResponse = http_client('GET', '/auth/me', null, $jar);
  ok("DSA staff /auth/me succeeds", $meResponse['status'] === 200);
  ok("DSA staff /auth/me role is dsa-staff", (string)($meResponse['body']['data']['user']['role'] ?? '') === 'dsa-staff');
  unlink($jar);

  // 7. SCS staff logs in (no officer row)
  $jar = tempnam($tempDir, 'phase3a-');
  $response = http_client('POST', '/auth/login', 
    ['email' => $scsStaff['email'], 'password' => $testPass], 
    $jar);
  ok("SCS staff logs in (200)", response_success($response));
  ok("SCS staff role is scs-staff", (string)($response['body']['data']['role'] ?? '') === 'scs-staff');

  // Verify /auth/me returns correct role
  $meResponse = http_client('GET', '/auth/me', null, $jar);
  ok("SCS staff /auth/me succeeds", $meResponse['status'] === 200);
  ok("SCS staff /auth/me role is scs-staff", (string)($meResponse['body']['data']['user']['role'] ?? '') === 'scs-staff');
  unlink($jar);

  // Cleanup
  echo "\nCleaning up test users...\n";
  $db->prepare('DELETE FROM ssc_officers WHERE user_id IN (?, ?, ?, ?, ?)')->execute([
    $pendingOfficer['id'], $rejectedOfficer['id'], $deactivatedOfficer['id'], 
    $approvedOfficer['id'], $pendingPsitsOfficer['id']
  ]);
  $db->prepare('DELETE FROM users WHERE id IN (?, ?, ?, ?, ?, ?, ?)')->execute([
    $pendingOfficer['id'], $rejectedOfficer['id'], $deactivatedOfficer['id'],
    $approvedOfficer['id'], $pendingPsitsOfficer['id'], $dsaStaff['id'], $scsStaff['id']
  ]);

  echo "\n$pass assertions passed";
  if (!empty($failures)) {
    echo ", " . count($failures) . " FAILED:\n";
    foreach ($failures as $failure) {
      echo "  - $failure\n";
    }
    $exitCode = 1;
  } else {
    echo "\n";
    $exitCode = 0;
  }

} catch (Throwable $e) {
  echo "\nERROR: " . $e->getMessage() . "\n";
  echo "Server log:\n";
  echo file_get_contents($serverLog);
  echo "\n";
  $exitCode = 1;

} finally {
  // Stop server
  if (is_resource($server)) {
    proc_terminate($server);
    proc_close($server);
  }
}

exit($exitCode);
?>