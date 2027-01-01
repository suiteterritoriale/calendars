-- Put the user principals in lowercase.
--
-- The login uses the lowercase email. A user principal in another case
-- holds shares that its user never sees. This migration moves the rows
-- of each such principal to the lowercase principal, and creates the
-- lowercase principal when it does not exist. It is idempotent: on a
-- second run, it finds no principal to fix.

BEGIN;

-- Lowercase A-Z only, as the backend does.
CREATE FUNCTION pg_temp.ascii_lower(value text) RETURNS text
LANGUAGE sql IMMUTABLE
AS $$ SELECT translate(value, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz') $$;

CREATE TEMP TABLE principal_case_fix ON COMMIT DROP AS
SELECT id AS old_id,
       uri AS old_uri,
       pg_temp.ascii_lower(uri) AS new_uri,
       substr(uri, length('principals/users/') + 1) AS old_name,
       substr(pg_temp.ascii_lower(uri), length('principals/users/') + 1) AS new_name
FROM principals
WHERE uri LIKE 'principals/users/%'
  AND uri <> pg_temp.ascii_lower(uri);

-- Keep one instance for each calendar of a principal. The order of
-- preference is the owner instance, the instance already in lowercase,
-- then the highest access. Record the instance that each instance
-- becomes, to fix the channel paths.
CREATE TEMP TABLE instance_rank ON COMMIT DROP AS
SELECT ci.id,
       ci.principaluri,
       ci.uri,
       row_number() OVER w AS rank,
       first_value(ci.id) OVER w AS survivor_id
FROM calendarinstances ci
WHERE pg_temp.ascii_lower(ci.principaluri) IN (SELECT new_uri FROM principal_case_fix)
WINDOW w AS (
  PARTITION BY pg_temp.ascii_lower(ci.principaluri), ci.calendarid
  ORDER BY (ci.access = 1) DESC,
           (ci.principaluri = pg_temp.ascii_lower(ci.principaluri)) DESC,
           ci.access DESC,
           ci.id
);

CREATE TEMP TABLE instance_survivor ON COMMIT DROP AS
SELECT '/calendars/users/' || substr(principaluri, length('principals/users/') + 1)
         || '/' || uri || '/' AS old_path,
       substr(pg_temp.ascii_lower(principaluri), length('principals/users/') + 1) AS new_name,
       survivor_id
FROM instance_rank;

DELETE FROM calendarinstances
WHERE id IN (SELECT id FROM instance_rank WHERE rank > 1);

-- Drop the properties of the instances deleted above.
DELETE FROM propertystorage
WHERE path IN (
  SELECT 'calendars/users/' || substr(principaluri, length('principals/users/') + 1) || '/' || uri
  FROM instance_rank
  WHERE rank > 1
);

-- Two principals can each have an instance with the same URI, such as
-- "default". A calendar and a subscription share the same names too.
-- Give a new unique URI to the instance that moves, and move its
-- properties with it.
CREATE TEMP TABLE instance_uri_fix ON COMMIT DROP AS
WITH moving AS MATERIALIZED (
  SELECT ci.id, f.old_name, ci.uri, left(ci.uri, 150) || '-' || gen_random_uuid() AS new_uri
  FROM calendarinstances ci
  JOIN principal_case_fix f ON ci.principaluri = f.old_uri
  WHERE EXISTS (SELECT 1 FROM calendarinstances k
                WHERE k.principaluri = f.new_uri AND k.uri = ci.uri)
     OR EXISTS (SELECT 1 FROM calendarinstances k
                JOIN principal_case_fix g ON k.principaluri = g.old_uri
                WHERE g.new_uri = f.new_uri AND k.uri = ci.uri AND k.id < ci.id)
     OR EXISTS (SELECT 1 FROM calendarsubscriptions k
                WHERE k.principaluri = f.new_uri AND k.uri = ci.uri)
)
SELECT id,
       'calendars/users/' || old_name || '/' || uri AS old_path,
       'calendars/users/' || old_name || '/' || new_uri AS new_path,
       new_uri
FROM moving;

UPDATE propertystorage ps
SET path = u.new_path || substr(ps.path, length(u.old_path) + 1)
FROM instance_uri_fix u
WHERE ps.path = u.old_path OR starts_with(ps.path, u.old_path || '/');

UPDATE calendarinstances ci
SET uri = u.new_uri
FROM instance_uri_fix u
WHERE ci.id = u.id;

UPDATE calendarinstances ci
SET principaluri = f.new_uri,
    share_href = pg_temp.ascii_lower(ci.share_href)
FROM principal_case_fix f
WHERE ci.principaluri = f.old_uri;

-- Move the properties of the calendar home, of its calendars and of the
-- principal. Drop the old property when the new path already has it.
CREATE TEMP TABLE property_case_fix ON COMMIT DROP AS
SELECT ps.id,
       ps.name,
       pg_temp.ascii_lower(left(ps.path, length(prefix.old))) || substr(ps.path, length(prefix.old) + 1)
         AS new_path
FROM propertystorage ps
JOIN (
  SELECT 'calendars/users/' || old_name AS old FROM principal_case_fix
  UNION
  SELECT old_uri FROM principal_case_fix
) prefix
  ON ps.path = prefix.old OR starts_with(ps.path, prefix.old || '/');

DELETE FROM propertystorage
WHERE id IN (
  SELECT m.id FROM property_case_fix m
  WHERE EXISTS (SELECT 1 FROM propertystorage ps
                WHERE ps.path = m.new_path AND ps.name = m.name)
     OR EXISTS (SELECT 1 FROM property_case_fix o
                WHERE o.new_path = m.new_path AND o.name = m.name AND o.id < m.id)
);

UPDATE propertystorage ps
SET path = m.new_path
FROM property_case_fix m
WHERE ps.id = m.id;

-- Keep one scheduling message for each URI of a principal, preferably
-- the one already in lowercase.
DELETE FROM schedulingobjects
WHERE id IN (
  SELECT id FROM (
    SELECT s.id,
           row_number() OVER (
             PARTITION BY pg_temp.ascii_lower(s.principaluri), s.uri
             ORDER BY (s.principaluri = pg_temp.ascii_lower(s.principaluri)) DESC, s.id
           ) AS rank
    FROM schedulingobjects s
    WHERE pg_temp.ascii_lower(s.principaluri) IN (SELECT new_uri FROM principal_case_fix)
  ) ranked
  WHERE rank > 1
);

UPDATE schedulingobjects s
SET principaluri = f.new_uri
FROM principal_case_fix f
WHERE s.principaluri = f.old_uri;

-- Give a new URI to a subscription or an address book that has the URI
-- of another one of the same lowercase principal. A subscription also
-- gets a new URI when a calendar of that principal has its URI.
UPDATE calendarsubscriptions s
SET uri = left(s.uri, 150) || '-' || gen_random_uuid()
FROM principal_case_fix f
WHERE s.principaluri = f.old_uri
  AND (EXISTS (SELECT 1 FROM calendarsubscriptions k
               WHERE pg_temp.ascii_lower(k.principaluri) = f.new_uri AND k.uri = s.uri
                 AND (k.principaluri = f.new_uri OR k.id < s.id))
       OR EXISTS (SELECT 1 FROM calendarinstances k
                  WHERE k.principaluri = f.new_uri AND k.uri = s.uri));

UPDATE calendarsubscriptions s
SET principaluri = f.new_uri
FROM principal_case_fix f
WHERE s.principaluri = f.old_uri;

UPDATE addressbooks a
SET uri = left(a.uri, 150) || '-' || gen_random_uuid()
FROM principal_case_fix f
WHERE a.principaluri = f.old_uri
  AND EXISTS (SELECT 1 FROM addressbooks k
              WHERE pg_temp.ascii_lower(k.principaluri) = f.new_uri AND k.uri = a.uri
                AND (k.principaluri = f.new_uri OR k.id < a.id));

UPDATE addressbooks a
SET principaluri = f.new_uri
FROM principal_case_fix f
WHERE a.principaluri = f.old_uri;

-- Rename one principal for each address that has no lowercase principal,
-- then delete the others.
UPDATE principals p
SET uri = f.new_uri,
    email = pg_temp.ascii_lower(p.email)
FROM (
  SELECT DISTINCT ON (new_uri) old_id, new_uri
  FROM principal_case_fix
  WHERE new_uri NOT IN (SELECT uri FROM principals)
  ORDER BY new_uri, old_id
) f
WHERE p.id = f.old_id;

DELETE FROM groupmembers g
USING principals p, principal_case_fix f
WHERE p.id = f.old_id
  AND p.uri = f.old_uri
  AND (g.principal_id = p.id OR g.member_id = p.id);

DELETE FROM principals p
USING principal_case_fix f
WHERE p.id = f.old_id
  AND p.uri = f.old_uri;

UPDATE principals
SET email = pg_temp.ascii_lower(email)
WHERE uri LIKE 'principals/users/%'
  AND email <> pg_temp.ascii_lower(email);

-- Point the channels to the instance that their calendar now has, then
-- put the user part of the other channel paths in lowercase. The
-- channels are in the backend table, in the same database.
DO $$
BEGIN
  IF to_regclass('calendars_channel') IS NULL THEN
    RETURN;
  END IF;

  UPDATE calendars_channel c
  SET caldav_path = '/calendars/users/' || s.new_name || '/' || ci.uri || '/'
  FROM instance_survivor s
  JOIN calendarinstances ci ON ci.id = s.survivor_id
  WHERE c.caldav_path = s.old_path;

  UPDATE calendars_channel c
  SET caldav_path = '/calendars/users/' || f.new_name
                    || substr(c.caldav_path, length('/calendars/users/' || f.old_name) + 1)
  FROM principal_case_fix f
  WHERE starts_with(c.caldav_path, '/calendars/users/' || f.old_name || '/');
END $$;

COMMIT;
