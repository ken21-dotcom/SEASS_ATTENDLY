# PHASE 3: New Roles, Scope Filtering & Officer Approval

## Agreed Decisions (Confirmed with Instructor)

### Acronyms
- **DSA** = Department of Student Affairs (system-wide staff)
- **SSC** = Supreme Student Council (student officers)
- **PSITS** = Philippine Society of Information Technology Students (student officers, BSIT only)
- **BSIT** = Bachelor of Science in Information Technology (Pagadian Campus)

### User Roles (New)
1. **administrator** (admin): System-wide, unchanged.
2. **dsa_staff** (dsa-staff): NEW. Department of Student Affairs staff. System-wide access. Created by Admin with temp password, active immediately (no approval needed).
3. **scs_staff** (scs-staff): NEW. School of Computing Studies staff. Limited to School of Computing Studies / BSIT students. Created by Admin with temp password, active immediately.
4. **ssc_officer** (ssc-officer): EXISTING. Appointed by DSA staff. Requires Admin approval. Status: pending → approved / rejected / deactivated.
5. **psits_officer** (psits-officer): NEW. Appointed by SCS staff (SCS staff may only appoint BSIT students). Requires Admin approval. Status: pending → approved / rejected / deactivated.
6. **student**: EXISTING. Unchanged.

### Officer Rules
- **Staff creation**: Admin only. POST /users/staff. Creates dsa_staff or scs_staff with temp password (must_change_password=true), active immediately.
- **Officer appointment**: 
  - Only DSA staff may appoint SSC officers via POST /users/officers with organization=SSC
  - Only SCS staff may appoint PSITS officers via POST /users/officers with organization=PSITS
  - Result is status=pending
- **Officer approval**: Admin only via PATCH /users/:id/status. Can approve, reject, or deactivate.
- **Login blocked for**: pending officers (message: "pending approval, check back soon"), rejected officers (message: "account rejected, contact admin"), deactivated officers (message: "account deactivated, contact admin"). Staff roles (dsa_staff, scs_staff) log in immediately with no approval check.
- **Officer table**: Single ssc_officers table with organization column (SSC / PSITS). Fields: user_id, status (pending/approved/deactivated/rejected), organization, rejected_by (user.id), rejected_at (timestamp), rejection_reason (varchar).

### Confirmed Additional Rules (Phase 3a Kickoff)
- **Officer appointment authority**: Only dsa_staff may appoint SSC officers; only scs_staff may appoint PSITS officers (SCS staff may only appoint Computing Studies students). New officers start as pending; only Admin approves or rejects via PATCH /users/:id/status. Rejected officers are never deleted.
- **Corrections scope**: Admin, DSA staff and SSC officers review all; SCS staff and PSITS officers review only in-scope students; students see only their own.
- **Events scope**: All roles may list in-scope events, but edit and delete are allowed only for events inside the caller's own scope.
- **/audit-logs access**: Admin and ssc-officer only (no new staff roles).
- **GET /users for non-admin**: Returns students only, within the caller's scope.
- **must_change_password**: Staff and officer accounts get must_change_password=true on creation/appointment, enforced on first login.

### Scope Rules (Server-Derived, Never from Client)
Scope is determined by user role + scope columns in users table:
- **users.scope_school**: NULL (all schools) or specific school name
- **users.scope_program**: NULL (unrestricted) or 'BSIT'

**Scope per resource:**

#### Students
- Admin, DSA staff: 1=1 (all students)
- SCS staff: WHERE school = :scope_school (Computing Studies only)
- SSC officer: 1=1 (all students, appointed by DSA)
- PSITS officer: WHERE program = :scope_program (BSIT only)
- Student: WHERE user_id = self

#### Events
- Admin, DSA staff: 1=1 (all events)
- SCS staff, PSITS officer: WHERE (target_school = :scope_school OR target_school IS NULL)
- SSC officer: 1=1 (all events, appointed by DSA)
- Student: 1=1 (see all events, but kiosk checks student's school matches event target)
- **Event creation enforcement**: DSA/SSC can target any school or NULL; SCS/PSITS forced to target_school = 'School of Computing Studies'

#### Attendance
- Admin, DSA staff: 1=1
- SCS staff: WHERE student.school = :scope_school
- SSC officer: 1=1
- PSITS officer: WHERE student.program = :scope_program
- Student: WHERE student_id = self
- **Fingerprint/manual check-in**: Scope checked via event target_school: if event.target_school is not NULL and does not match student's school, reject with 403

#### Corrections (Attendance Correction Requests)
- **Review/list**: Admin, DSA staff see all; SCS staff, PSITS officer see scoped students only; SSC officer see all; Student see own only
- **Approve/reject**: Same scope as review

#### Reports (Attendance, Sanctions)
- Admin, DSA staff: all data
- SCS staff: WHERE school = :scope_school
- SSC officer: all data
- PSITS officer: WHERE program = :scope_program
- Student: N/A

### Route Changes

#### New Routes
- **POST /users/staff** (admin only): Create dsa_staff or scs_staff. Body: { firstName, lastName, email, role (dsa_staff|scs_staff), scope_school (for scs_staff only) }. Result: temp password, must_change_password=true, active immediately.
- **POST /users/officers** (dsa_staff OR scs_staff only):
  - Caller must be dsa_staff to appoint SSC officers (organization=SSC)
  - Caller must be scs_staff to appoint PSITS officers (organization=PSITS)
  - Caller may only appoint students in their scope (SCS staff: School of Computing Studies only)
  - Body: { studentId, organization (SSC|PSITS) }
  - Result: status=pending, requires Admin approval

#### Modified Routes
- **GET /users**: Non-admin roles return only students (never staff/officers), within scope. Admin returns all users.
- **PATCH /users/:id/status** (admin only): Approve, reject, or deactivate officers. For reject: include rejection_reason. Update ssc_officers.rejected_by, rejected_at, rejection_reason, status.
- **GET /events**: Scoped by role (target_school matching)
- **POST /events**: Scoped enforcement (SCS/PSITS forced to Computing Studies)
- **PATCH /events/:id, DELETE /events/:id**: Scope check (event must be in caller's scope)
- **GET /attendance**: Scoped by role (via student school/program)
- **POST /attendance/fingerprint, POST /attendance/manual**: Scope check on event target_school vs student school
- **GET /reports/attendance, GET /reports/sanctions**: Scoped by role
- **GET /attendance-corrections**: Scoped list by role
- **PATCH /attendance-corrections/:id/review**: Scoped by role (can only approve/deny if student is in scope)
- **GET /audit-logs**: admin, ssc-officer only (not new staff roles)
- **POST /stations/:id/heartbeat**: Remove scope, any kiosk-allowed role (admin, ssc-officer, dsa-staff, scs-staff, psits-officer)

#### Unchanged Routes
- Student endpoints: /me/attendance, /me/correction-requests, /users/me/sanctions, /users/me/profile, /users/me/deactivate, POST /attendance-corrections, etc. remain student-only

### Audit Logging
Write to audit_logs for:
- Admin creates staff: action='staff_created', actor=admin.id, role=dsa_staff|scs_staff, target_user_id, details=JSON
- DSA staff appoints SSC officer: action='officer_appointed', actor=dsa_staff.id, role=ssc_officer, target_user_id, details={organization:'SSC'}
- SCS staff appoints PSITS officer: action='officer_appointed', actor=scs_staff.id, role=psits_officer, target_user_id, details={organization:'PSITS'}
- Admin approves officer: action='officer_approved', actor=admin.id, target_user_id, details={role,organization}
- Admin rejects officer: action='officer_rejected', actor=admin.id, target_user_id, reason=rejection_reason, details={role,organization}
- Admin deactivates officer: action='officer_deactivated', actor=admin.id, target_user_id, details={role,organization}

### Scope Helper Implementation
**Location**: attendly-backend/src/Auth.php  
**Method**: public function scopeFor(array \, string \): array  
**Returns**: ['condition' => string (SQL WHERE clause), 'params' => array<string, mixed> (for prepared statements)]  
**Usage**: Called in Repository.php queries. Each named parameter is unique per query (PDO requirement).

---

## Phase 3 Breakdown

### 3a) CURRENT — Migration, Auth Roles & Officer Login ✅ IN PROGRESS
**Files**:
- attendly-backend/db/migrations/047_add_staff_roles_and_scope.sql (DONE)
- attendly-backend/src/Auth.php: scopeFor method (DONE), role mapping, officer login checks

**Tasks**:
- [x] Migration 047 (roles, scope columns, officer organization)
- [x] Add scopeFor() method to Auth.php
- [ ] Update Auth.php login: distinct messages for pending/rejected/deactivated officers; staff bypass approval
- [ ] Update role mapping: dsa-staff, scs-staff, psits-officer
- [ ] Tests: all roles log in; pending officer rejected; rejected officer rejected; deactivated officer rejected; staff active immediately

### 3b) Scope Application & Route Splits
**Files**:
- attendly-backend/src/Repository.php: apply scopeFor to all queries
- attendly-backend/src/routes.php: new routes, scope enforcement
- Tools/tests: scope rejection, client-supplied scope ignored

**Tasks**:
- [ ] Repository.php: studentList, eventList, attendanceList, correctionList, reportQueries all use scopeFor
- [ ] routes.php: POST /users/staff, split POST /users/officers, scope checks on attendance/fingerprint/manual
- [ ] API tests: SCS staff cannot read Nursing student; client scope ignored

### 3c) Admin UI
**Files**:
- student-attendance-system/pages/administrator/admin-create-staff.html (NEW)
- student-attendance-system/pages/administrator/admin-officer-approvals.html (NEW)
- student-attendance-system/pages/administrator/admin-dashboard.html (UPDATE)
- student-attendance-system/js/administrator-panel.js (UPDATE)

**Tasks**:
- [ ] Admin staff creation form
- [ ] Admin officer approval queue (pending officers, approve/reject)
- [ ] Dashboard links to new pages

### 3d) Audit Logs & Final Tests
**Files**:
- attendly-backend/src/Repository.php: auditLog calls for all actions
- Tools/tests: audit log entries verified

**Tasks**:
- [ ] Audit log writes: staff create, officer appoint, officer approve/reject/deactivate
- [ ] Final test suite: all phases passing
- [ ] Verify git diff --stat

---

## Current State (End of Analysis)
- Migration 047 file created (not yet fully applied — partial application due to column already exists; resolve by checking DB state)
- Auth.php: scopeFor() method added, awaiting role mapping + login logic updates
- Ready for step 3a completion

---

## Next Steps (3a)
1. Complete Auth.php: finish login officer status checks, update role mappings
2. Write tests: login flow for all roles, pending/rejected/deactivated officer blocks
3. Run npm test, verify all 3a changes
4. Stop and await review before 3b
