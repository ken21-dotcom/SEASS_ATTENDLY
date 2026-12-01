-- Migration 046: rename department to school and drop block

ALTER TABLE students
    CHANGE COLUMN department school VARCHAR(100) NOT NULL DEFAULT 'Unassigned',
    DROP COLUMN IF EXISTS block;

ALTER TABLE events
    CHANGE COLUMN target_department target_school VARCHAR(100) NULL DEFAULT NULL;

UPDATE students
SET school = 'School of Computing Studies'
WHERE school IN ('Computer Studies', 'Computing Studies', 'School of Computing Studies');

UPDATE students
SET school = 'School of Nursing'
WHERE school IN ('Nursing', 'School of Nursing');

UPDATE students
SET school = 'School of Business and Management'
WHERE school IN ('Business', 'Business and Management', 'School of Business and Management');

UPDATE events
SET target_school = 'School of Computing Studies'
WHERE target_school IN ('Computer Studies', 'Computing Studies', 'School of Computing Studies');

UPDATE events
SET target_school = 'School of Nursing'
WHERE target_school IN ('Nursing', 'School of Nursing');

UPDATE events
SET target_school = 'School of Business and Management'
WHERE target_school IN ('Business', 'Business and Management', 'School of Business and Management');
