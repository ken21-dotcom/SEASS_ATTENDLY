-- Migration 051: add middle name to student profiles
-- Optional so existing rows and students without a middle name are unaffected.

ALTER TABLE students
    ADD COLUMN middle_name VARCHAR(100) NULL DEFAULT NULL AFTER first_name;
