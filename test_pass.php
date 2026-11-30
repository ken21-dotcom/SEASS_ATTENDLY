<?php
$pdo = new PDO("mysql:host=127.0.0.1;port=3306;dbname=attendly_seass_test", "root", "");
$stmt = $pdo->prepare("SELECT password_hash FROM users WHERE email = ?");
$stmt->execute(["admin@attendly.test"]);
$hash = $stmt->fetchColumn();
echo "Hash: " . $hash . "\n";
echo "Verify: " . (password_verify("attendly123", $hash) ? 'true' : 'false') . "\n";
