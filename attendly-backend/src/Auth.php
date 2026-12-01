<?php
/**
 * ATTENDLY - Session Authentication
 *
 * Passwords are verified with password_verify() against the bcrypt hash
 * stored in users.password_hash. Plaintext is never logged, compared
 * outside this function, or returned to the client.
 *
 * The frontend's localStorage SHA-256 scheme is prototype-only; this is
 * the replacement path.
 */

declare(strict_types=1);

namespace Attendly;

use PDO;

require_once __DIR__ . '/../config/session.php';
require_once __DIR__ . '/LoginThrottle.php';

final class Auth
{
    private ?LoginThrottle $throttle = null;

    public function __construct(private PDO $db)
    {
    }

    /**
     * Verify credentials and start a session.
     *
     * @return array the safe user record (no password hash)
     */
    public function login(string $email, string $password): array
    {
        $this->throttle ??= new LoginThrottle($this->db);
        $email = strtolower(trim($email));

        // Progressive lockout: checked before any lookup or password work and
        // applied whether or not the account exists, so it reveals nothing new.
        $this->throttle->assertNotLocked($email);
        $stmt = $this->db->prepare(
            'SELECT id, public_id, role, email, display_name, password_hash, status, must_change_password
             FROM users WHERE LOWER(email) = :email LIMIT 1'
        );
        $stmt->execute(['email' => $email]);
        $user = $stmt->fetch();

        // Always run a verification so a missing account and a wrong
        // password take the same amount of time.
        // A valid cost-10 dummy bcrypt hash keeps missing-user checks on the
        // same expensive verification path as an incorrect password.
        $hash = $user['password_hash'] ?? '$2y$10$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2uheWG/igi.';

        if (!password_verify($password, $hash) || $user === false) {
            $this->throttle->recordFailure($email);
            Response::fail('invalid_credentials', 'Invalid email or password.', 401);
        }

        // Correct password: reset the progressive counter before status checks.
        $this->throttle->clear($email);

        $status = (string) ($user['status'] ?? '');

        if ($status === 'pending') {
            Response::fail(
                'account_pending',
                'Your account is awaiting administrator approval.',
                403
            );
        }

        if ($status !== 'active') {
            Response::fail('account_deactivated', 'This account has been deactivated.', 403);
        }

        init_session();
        regenerate_session();

        // Officers (ssc_officer, psits_officer) need admin approval.
        // Staff roles (dsa_staff, scs_staff) are active immediately.
        if (in_array($user['role'], ['ssc_officer', 'psits_officer'], true)) {
            $officerStatus = $this->officerStatus((int) $user['id']);
            if ($officerStatus === 'pending') {
                Response::fail(
                    'officer_pending',
                    'Your account is pending approval - check back soon.',
                    403
                );
            }
            if ($officerStatus === 'rejected') {
                Response::fail(
                    'officer_rejected',
                    'Your account has been rejected - contact the administrator.',
                    403
                );
            }
            if ($officerStatus !== 'approved') {
                Response::fail(
                    'officer_deactivated',
                    'Your account has been deactivated - contact the administrator.',
                    403
                );
            }
        }


        $safe = $this->safeUser($user);

        $_SESSION['user_id'] = $safe['id'];
        $_SESSION['role']    = $safe['role'];

        return $safe;
    }

    /**
     * Destroy the current session.
     */
    public function logout(): void
    {
        init_session();
        destroy_session();
    }

    /**
     * Return the session's CSRF token, creating one on first use.
     *
     * The token lives in the server-side session, so it survives the
     * session_regenerate_id() call on login and stays valid for the
     * state-changing requests that follow.
     */
    public function csrfToken(): string
    {
        init_session();
        $token = $_SESSION['csrf_token'] ?? null;
        if (!is_string($token) || $token === '') {
            $token = bin2hex(random_bytes(32));
            $_SESSION['csrf_token'] = $token;
        }
        return $token;
    }

    /**
     * Reject a state-changing request whose X-CSRF-Token header does not
     * match the session token.
     */
    public function requireCsrfToken(): void
    {
        init_session();
        $expected = (string) ($_SESSION['csrf_token'] ?? '');
        $provided = (string) ($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');

        if ($expected === '' || $provided === '' || !hash_equals($expected, $provided)) {
            Response::fail('csrf_rejected', 'Request verification failed.', 403);
        }
    }

    /**
     * Resolve the signed-in user, or null when there is no valid session.
     */
    public function currentUser(): ?array
    {
        init_session();
        $id = $_SESSION['user_id'] ?? null;
        if ($id === null) {
            return null;
        }

        $stmt = $this->db->prepare(
            'SELECT id, public_id, role, email, display_name, status, must_change_password
             FROM users WHERE id = :id LIMIT 1'
        );
        $stmt->execute(['id' => (int) $id]);
        $user = $stmt->fetch();
        if ($user === false || $user['status'] !== 'active') {
            // Stale session pointing at a deleted, pending, or disabled account.
            $this->logout();
            return null;
        }

        if (trim((string) ($user['display_name'] ?? '')) === '') {
            $user['display_name'] = $this->displayName(
                (int) $user['id'],
                (string) $user['role'],
                (string) $user['email']
            );
        }
        return $this->safeUser($user);
    }

    /**
     * Require a signed-in user, else fail with 401.
     */
    public function requireUser(): array
    {
        $user = $this->currentUser();
        if ($user === null) {
            Response::fail('unauthenticated', 'Sign in to continue.', 401);
        }
        return $user;
    }

    /**
     * Require one of the given roles, else fail with 403.
     *
     * @param string[] $roles
     */
    public function requireRole(array $roles): array
    {
        $user = $this->requireUser();

        if (($user['mustChangePassword'] ?? false) === true) {
            Response::fail(
                'password_change_required',
                'Change your temporary password before continuing.',
                403
            );
        }

        if (!in_array($user['role'], $roles, true)) {
            Response::fail('forbidden', 'Your role cannot perform this action.', 403);
        }
        return $user;
    }

    /**
     * Update the signed-in user's password after verifying the current one.
     */
    public function changePassword(array $user, string $current, string $next): void
    {
        $next = Validator::password($next, 'newPassword');

        $stmt = $this->db->prepare('SELECT password_hash FROM users WHERE id = :id');
        $stmt->execute(['id' => $user['id']]);
        $hash = (string) $stmt->fetchColumn();

        if (!password_verify($current, $hash)) {
            Response::fail('invalid_credentials', 'Current password is incorrect.', 401);
        }

        $update = $this->db->prepare(
            'UPDATE users
             SET password_hash = :hash, must_change_password = 0, last_password_change = NOW()
             WHERE id = :id'
        );
        $update->execute([
            'hash' => password_hash($next, PASSWORD_DEFAULT),
            'id'   => $user['id'],
        ]);
    }

    private function officerStatus(int $userId): ?string
        {
            $stmt = $this->db->prepare(
                'SELECT status FROM ssc_officers WHERE user_id = :uid LIMIT 1'
            );
            $stmt->execute(['uid' => $userId]);
            $status = $stmt->fetchColumn();
            return $status === false ? null : (string) $status;
        }

  /**
   * Generate SQL scope condition for a user's role and school/program limits.
   * Returns [condition, params] for prepared statements.
   */
  public function scopeFor(array $user, string $resourceType): array {
    $role = $user['role'] ?? '';
    $school = $user['scope_school'] ?? null;
    $program = $user['scope_program'] ?? null;

    switch ($resourceType) {
      case 'students':
        return match($role) {
          'administrator', 'dsa_staff' => ['condition' => '1=1', 'params' => []],
          'scs_staff' => ['condition' => 's.school = :scope_school', 'params' => ['scope_school' => $school]],
          'ssc_officer' => ['condition' => '1=1', 'params' => []],
          'psits_officer' => ['condition' => 's.program = :scope_program', 'params' => ['scope_program' => $program]],
          'student' => ['condition' => 's.user_id = :self_user_id', 'params' => ['self_user_id' => $user['id']]],
          default => ['condition' => '0=1', 'params' => []]
        };
      case 'events':
        return match($role) {
          'administrator', 'dsa_staff' => ['condition' => '1=1', 'params' => []],
          'scs_staff' => ['condition' => '(e.target_school = :scope_school OR e.target_school IS NULL)', 'params' => ['scope_school' => $school]],
          'ssc_officer' => ['condition' => '1=1', 'params' => []],
          'psits_officer' => ['condition' => '(e.target_school = :scope_school OR e.target_school IS NULL)', 'params' => ['scope_school' => $school]],
          'student' => ['condition' => '1=1', 'params' => []],
          default => ['condition' => '0=1', 'params' => []]
        };
      case 'attendance':
        return match($role) {
          'administrator', 'dsa_staff' => ['condition' => '1=1', 'params' => []],
          'scs_staff' => ['condition' => 's.school = :scope_school', 'params' => ['scope_school' => $school]],
          'ssc_officer' => ['condition' => '1=1', 'params' => []],
          'psits_officer' => ['condition' => 's.program = :scope_program', 'params' => ['scope_program' => $program]],
          'student' => ['condition' => 'ar.student_id = :self_id', 'params' => ['self_id' => $user['id']]],
          default => ['condition' => '0=1', 'params' => []]
        };
      case 'corrections':
        return match($role) {
          'administrator', 'dsa_staff' => ['condition' => '1=1', 'params' => []],
          'scs_staff' => ['condition' => 's.school = :scope_school', 'params' => ['scope_school' => $school]],
          'ssc_officer' => ['condition' => '1=1', 'params' => []],
          'psits_officer' => ['condition' => 's.program = :scope_program', 'params' => ['scope_program' => $program]],
          'student' => ['condition' => 'ac.student_id = :self_id', 'params' => ['self_id' => $user['id']]],
          default => ['condition' => '0=1', 'params' => []]
        };
      case 'reports':
        return match($role) {
          'administrator', 'dsa_staff' => ['condition' => '1=1', 'params' => []],
          'scs_staff' => ['condition' => 's.school = :scope_school', 'params' => ['scope_school' => $school]],
          'ssc_officer' => ['condition' => '1=1', 'params' => []],
          'psits_officer' => ['condition' => 's.program = :scope_program', 'params' => ['scope_program' => $program]],
          'student' => ['condition' => '0=1', 'params' => []],
          default => ['condition' => '0=1', 'params' => []]
        };
      default:
        return ['condition' => '0=1', 'params' => []];
    }
  }

    /**
     * Best-effort human name; falls back to the account email.
     */
    private function displayName(int $userId, string $role, string $email): string
    {
        if ($role !== 'student') {
            return $email;
        }
        $stmt = $this->db->prepare(
            'SELECT first_name, last_name FROM students WHERE user_id = :uid LIMIT 1'
        );
        $stmt->execute(['uid' => $userId]);
        $row = $stmt->fetch();
        if ($row === false) {
            return $email;
        }
        return trim($row['first_name'] . ' ' . $row['last_name']) ?: $email;
    }

    /**
     * Translate a database role into the vocabulary the frontend uses.
     *
     * The database stores 'administrator' and 'ssc_officer'; every page,
     * requireAuth() guard, pageUrl() case and seeded localStorage record
     * uses 'admin' and 'ssc-officer'. Role is compared after this mapping
     * (see requireRole), so both sides must agree on these strings.
     */
    public static function clientRole(string $dbRole): string
    {
        return match ($dbRole) {
            'administrator'  => 'admin',
            'ssc_officer'    => 'ssc-officer',
            'dsa_staff'      => 'dsa-staff',
            'scs_staff'      => 'scs-staff',
            'psits_officer'  => 'psits-officer',
            default          => $dbRole,
        };
    }

    /**
     * Translate a client role back into the value stored in users.role.
     */
    public static function dbRole(string $clientRole): string
    {
        return match ($clientRole) {
            'admin'          => 'administrator',
            'ssc-officer'    => 'ssc_officer',
            'dsa-staff'      => 'dsa_staff',
            'scs-staff'      => 'scs_staff',
            'psits-officer'  => 'psits_officer',
            default          => $clientRole,
        };
    }

    /**
     * Strip anything the client must never see.
     *
     * @return array{
     *     id:int,publicId:?string,name:string,email:string,role:string,
     *     mustChangePassword:bool
     * }
     */
    private function safeUser(array $user): array
    {
        $name = trim((string) ($user['display_name'] ?? $user['name'] ?? ''));

        return [
            'id'                 => (int) $user['id'],
            'publicId'           => $user['public_id'] ?? null,
            'name'               => $name !== '' ? $name : (string) $user['email'],
            'email'              => (string) $user['email'],
            'role'               => self::clientRole((string) $user['role']),
            'mustChangePassword' => (bool) (int) ($user['must_change_password'] ?? 0),
        ];
    }
}
