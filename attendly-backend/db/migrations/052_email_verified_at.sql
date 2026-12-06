-- Migration 052: track when a user's email address was verified.
--
-- Pending registrations used to be indistinguishable from verified ones, so an
-- administrator could approve an account whose OTP was never entered, and a
-- repeated signup could rewrite a pending account's credentials without proof
-- of mailbox ownership. The column closes both gaps.
--
-- Backfill keeps existing accounts usable:
--   * every student account that is no longer pending was already usable;
--   * a pending account with neither a live OTP nor an expiry already passed
--     verification under the old flow (verifyOtp only cleared those columns).

ALTER TABLE users
    ADD COLUMN email_verified_at DATETIME NULL DEFAULT NULL AFTER otp_expires_at;

UPDATE users
SET email_verified_at = NOW()
WHERE role = 'student'
  AND status <> 'pending';

UPDATE users
SET email_verified_at = NOW()
WHERE role = 'student'
  AND status = 'pending'
  AND email_otp IS NULL
  AND otp_expires_at IS NULL;
