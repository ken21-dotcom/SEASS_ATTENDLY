-- Migration 047: Add staff roles, scope, and unified officer organization

-- Extend users.role with new staff and officer roles
ALTER TABLE users MODIFY COLUMN role ENUM('student', 'ssc_officer', 'administrator', 'dsa_staff', 'scs_staff', 'psits_officer') NOT NULL;

-- Add scope columns to users table
ALTER TABLE users 
  ADD COLUMN IF NOT EXISTS scope_school VARCHAR(100) NULL DEFAULT NULL AFTER role,
  ADD COLUMN IF NOT EXISTS scope_program VARCHAR(50) NULL DEFAULT NULL AFTER scope_school;

-- Add organization, appointment, and rejection tracking to ssc_officers
ALTER TABLE ssc_officers 
  ADD COLUMN IF NOT EXISTS organization ENUM('SSC', 'PSITS') NOT NULL DEFAULT 'SSC' AFTER status,
  ADD COLUMN IF NOT EXISTS appointed_by INT UNSIGNED NULL DEFAULT NULL AFTER organization,
  ADD COLUMN IF NOT EXISTS rejected_by INT UNSIGNED NULL DEFAULT NULL AFTER appointed_by,
  ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMP NULL DEFAULT NULL AFTER rejected_by,
  ADD COLUMN IF NOT EXISTS rejection_reason VARCHAR(500) NULL DEFAULT NULL AFTER rejected_at;

-- Extend status to include rejected
ALTER TABLE ssc_officers MODIFY COLUMN status ENUM('pending', 'approved', 'deactivated', 'rejected') NOT NULL DEFAULT 'pending';

-- Create indexes for scope queries
CREATE INDEX IF NOT EXISTS idx_users_scope_school ON users (scope_school);
CREATE INDEX IF NOT EXISTS idx_users_role_scope ON users (role, scope_school);

-- Normalize existing ssc_officers (all are SSC organization)
UPDATE ssc_officers SET organization = 'SSC' WHERE organization IS NULL OR organization = '';