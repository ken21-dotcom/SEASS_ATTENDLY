-- Migration 046: rename department to school and drop block

ALTER TABLE students
    CHANGE COLUMN department school VARCHAR(100) NOT NULL DEFAULT 'Unassigned',
    DROP COLUMN IF EXISTS block;

ALTER TABLE events
    CHANGE COLUMN target_department target_school VARCHAR(100) NULL DEFAULT NULL;

UPDATE students
SET school = CASE
    WHEN school LIKE '%Computer%' OR school LIKE '%Computing%' THEN 'School of Computing Studies'
    WHEN school LIKE '%Nursing%' THEN 'School of Nursing'
    WHEN school LIKE '%Business%' THEN 'School of Business and Management'
    ELSE school
END;

UPDATE events
SET target_school = CASE
    WHEN target_school LIKE '%Computer%' OR target_school LIKE '%Computing%' THEN 'School of Computing Studies'
    WHEN target_school LIKE '%Nursing%' THEN 'School of Nursing'
    WHEN target_school LIKE '%Business%' THEN 'School of Business and Management'
    ELSE target_school
END
WHERE target_school IS NOT NULL;
