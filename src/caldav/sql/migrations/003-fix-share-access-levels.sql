-- Clear the share access levels that do not agree with the access.
-- "freebusy" is valid only with read (2). "admin" is valid only with
-- read-write (3). Old versions did not check this. An "admin" level
-- now lets a sharee manage the shares.
-- Idempotent: safe to run multiple times.

UPDATE calendarinstances SET share_access_level = NULL
WHERE (share_access_level = 'freebusy' AND access <> 2)
   OR (share_access_level = 'admin' AND access <> 3)
   OR share_access_level NOT IN ('freebusy', 'admin');
