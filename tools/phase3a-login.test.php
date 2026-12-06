<?php
declare(strict_types=1);

/**
 * Phase 3a: New roles and officer login checks
 * Tests: role mappings, officer status checks, officerStatus method
 * Run: php tools/phase3a-login.test.php
 */

require_once __DIR__ . '/../attendly-backend/src/Auth.php';
require_once __DIR__ . '/../attendly-backend/config/db.php';

use Attendly\Auth;

$db = new PDO('mysql:host=localhost;dbname=attendly_seass_test', 'root', '');
$db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

$auth = new Auth($db);
$pass = 0;
$failures = [];

function ok(string $name, bool $condition) {
  global $pass, $failures;
  if ($condition) {
    $pass++;
    echo ".";
  } else {
    $failures[] = $name;
    echo "F";
  }
}

echo "Phase 3a: Role Mappings and Login Tests\n";

// ─────────────────────────────────────────────────────────────
// Test 1: clientRole (db -> client) mappings
// ─────────────────────────────────────────────────────────────
echo "\nRole Mappings (db -> client):\n";
ok("administrator -> admin", Auth::clientRole("administrator") === "admin");
ok("ssc_officer -> ssc-officer", Auth::clientRole("ssc_officer") === "ssc-officer");
ok("dsa_staff -> dsa-staff", Auth::clientRole("dsa_staff") === "dsa-staff");
ok("scs_staff -> scs-staff", Auth::clientRole("scs_staff") === "scs-staff");
ok("psits_officer -> psits-officer", Auth::clientRole("psits_officer") === "psits-officer");
ok("student -> student (passthrough)", Auth::clientRole("student") === "student");

// ─────────────────────────────────────────────────────────────
// Test 2: dbRole (client -> db) mappings (reverse)
// ─────────────────────────────────────────────────────────────
echo "\nRole Mappings (client -> db):\n";
ok("admin -> administrator", Auth::dbRole("admin") === "administrator");
ok("ssc-officer -> ssc_officer", Auth::dbRole("ssc-officer") === "ssc_officer");
ok("dsa-staff -> dsa_staff", Auth::dbRole("dsa-staff") === "dsa_staff");
ok("scs-staff -> scs_staff", Auth::dbRole("scs-staff") === "scs_staff");
ok("psits-officer -> psits_officer", Auth::dbRole("psits-officer") === "psits_officer");
ok("student -> student (passthrough)", Auth::dbRole("student") === "student");

// ─────────────────────────────────────────────────────────────
// Test 3: Role mapping round-trips
// ─────────────────────────────────────────────────────────────
echo "\nRound-trip Tests:\n";
$allDbRoles = ["administrator", "ssc_officer", "dsa_staff", "scs_staff", "psits_officer", "student"];
foreach ($allDbRoles as $dbRole) {
  $clientRole = Auth::clientRole($dbRole);
  $backToDb = Auth::dbRole($clientRole);
  ok("$dbRole -> $clientRole -> $backToDb", $backToDb === $dbRole);
}

// ─────────────────────────────────────────────────────────────
// Test 4: Officer status method
// ─────────────────────────────────────────────────────────────
echo "\nOfficer Status Method (via private officerStatus):\n";

// Use reflection to test private method
$method = new ReflectionMethod($auth, 'officerStatus');
$method->setAccessible(true);

// Find an approved officer in the test DB
$stmt = $db->prepare('SELECT u.id FROM users u JOIN ssc_officers s ON u.id = s.user_id WHERE s.status = ? LIMIT 1');
$stmt->execute(['approved']);
$row = $stmt->fetch(PDO::FETCH_ASSOC);

if ($row) {
  $status = $method->invoke($auth, (int)$row['id']);
  ok("Approved officer returns 'approved'", $status === 'approved');
} else {
  ok("Approved officer exists in test DB", false);
}

// Test with non-existent user
$status = $method->invoke($auth, 99999);
ok("Non-existent officer returns null", $status === null);

// ─────────────────────────────────────────────────────────────
// Test 5: Database structure for officers
// ─────────────────────────────────────────────────────────────
echo "\nDatabase Structure Tests:\n";

// Check that appointed_by and rejected_by columns exist
$stmt = $db->prepare('
  SELECT COLUMN_NAME FROM information_schema.COLUMNS 
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = "ssc_officers" AND COLUMN_NAME IN ("appointed_by", "rejected_by")
');
$stmt->execute();
$columns = $stmt->fetchAll(PDO::FETCH_ASSOC);
ok("appointed_by column exists", count(array_filter($columns, fn($c) => $c['COLUMN_NAME'] === 'appointed_by')) === 1);
ok("rejected_by column exists", count(array_filter($columns, fn($c) => $c['COLUMN_NAME'] === 'rejected_by')) === 1);

// Check organization column
$stmt = $db->prepare('
  SELECT COLUMN_NAME FROM information_schema.COLUMNS 
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = "ssc_officers" AND COLUMN_NAME = "organization"
');
$stmt->execute();
$row = $stmt->fetch(PDO::FETCH_ASSOC);
ok("organization column exists", $row !== false);

// Check status ENUM includes rejected
$stmt = $db->prepare('
  SELECT COLUMN_TYPE FROM information_schema.COLUMNS 
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = "ssc_officers" AND COLUMN_NAME = "status"
');
$stmt->execute();
$row = $stmt->fetch(PDO::FETCH_ASSOC);
ok("status ENUM includes rejected", strpos($row['COLUMN_TYPE'], 'rejected') !== false);

// Check users scope columns exist
$stmt = $db->prepare('
  SELECT COLUMN_NAME FROM information_schema.COLUMNS 
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = "users" AND COLUMN_NAME IN ("scope_school", "scope_program")
');
$stmt->execute();
$columns = $stmt->fetchAll(PDO::FETCH_ASSOC);
ok("scope_school column exists", count(array_filter($columns, fn($c) => $c['COLUMN_NAME'] === 'scope_school')) === 1);
ok("scope_program column exists", count(array_filter($columns, fn($c) => $c['COLUMN_NAME'] === 'scope_program')) === 1);

echo "\n$pass assertions passed";
if (!empty($failures)) {
  echo ", " . count($failures) . " FAILED:\n";
  foreach ($failures as $failure) {
    echo "  - $failure\n";
  }
  exit(1);
}
echo "\n";
exit(0);