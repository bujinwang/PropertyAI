-- Add SUSPICIOUS_ACTIVITY to the IncidentType enum.
--
-- Note: IncidentType itself is not created by any migration in this repo's
-- history (it entered the database through `prisma db push`, which is the
-- documented reconciliation step in CI). Keep this migration idempotent so it
-- applies both to a fully migrated database (where the type exists) and to a
-- pushed-but-unmigrated one:
--   * create the type with its full value set if it does not exist;
--   * otherwise add only the new value, guarded against duplicate addition.
--
-- ALTER TYPE ... ADD VALUE cannot run inside a transaction block on older
-- PostgreSQL, and CREATE TYPE cannot be nested in a DO block that also adds a
-- value of the same type in one statement; the conditional DO handles both.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'IncidentType') THEN
    CREATE TYPE "IncidentType" AS ENUM (
      'BRUTE_FORCE',
      'SUSPICIOUS_LOGIN',
      'SUSPICIOUS_ACTIVITY',
      'UNAUTHORIZED_ACCESS',
      'DATA_BREACH',
      'MALWARE',
      'PHISHING',
      'COMPLIANCE_VIOLATION',
      'OTHER'
    );
  ELSIF NOT EXISTS (
    SELECT 1
      FROM pg_enum e
      JOIN pg_type t ON t.oid = e.enumtypid
     WHERE t.typname = 'IncidentType'
       AND e.enumlabel = 'SUSPICIOUS_ACTIVITY'
  ) THEN
    ALTER TYPE "IncidentType" ADD VALUE 'SUSPICIOUS_ACTIVITY';
  END IF;
END
$$;
