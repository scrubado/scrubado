-- Run this COMPLETE file in the intended Neon database's SQL Editor.
-- Installs ONLY migration 013 and records its checksum atomically.
-- Do NOT run scripts/migrate.js against unreconciled production.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(2026,1009);
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='012') THEN
    RAISE EXCEPTION 'Migration 012 must be recorded first';
  END IF;
  IF EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='013') THEN
    RAISE EXCEPTION 'Migration 013 is already recorded. Do not apply this installer again';
  END IF;
END $$;
-- Additive hiring workflow; migration runner owns transaction.
-- Independent of the paused governance migrations 009-011.
CREATE TABLE public.cleaner_application_hiring (
  application_id uuid PRIMARY KEY REFERENCES public.cleaner_applications(id) ON DELETE RESTRICT,
  stage text NOT NULL CHECK (stage IN ('new','under_review','first_interview','second_interview','trial_clean','approved','declined')),
  revision integer NOT NULL CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.cleaner_application_hiring_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES public.cleaner_applications(id) ON DELETE RESTRICT,
  revision integer NOT NULL CHECK (revision > 0),
  from_stage text NOT NULL CHECK (from_stage IN ('new','under_review','first_interview','second_interview','trial_clean','approved','declined')),
  to_stage text NOT NULL CHECK (to_stage IN ('new','under_review','first_interview','second_interview','trial_clean','approved','declined')),
  actor_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  actor_email varchar(255) NOT NULL,
  note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (application_id, revision),
  CHECK (from_stage <> to_stage)
);
CREATE FUNCTION public.prevent_hiring_history_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Recruitment hiring history is append-only';
END;
$$;
CREATE TRIGGER hiring_history_immutable
  BEFORE UPDATE OR DELETE ON public.cleaner_application_hiring_history
  FOR EACH ROW EXECUTE FUNCTION public.prevent_hiring_history_mutation();
COMMENT ON TABLE public.cleaner_application_hiring IS
  'Internal hiring stage only. Does not alter submission state, create accounts, or grant cleaner eligibility. No row means new/revision 0.';
COMMENT ON TABLE public.cleaner_application_hiring_history IS
  'Internal append-only status history. Keep notes free of background-check details, identity documents, medical data, and credentials.';

INSERT INTO public.schema_migrations(version,checksum,filename,application_method)
VALUES('013','4e01ecb2bd0330b1d64d55047688c5e8f3b5eca558437c06d592c13df545f1a1','013-recruitment-hiring.sql','executed');
COMMIT;
SELECT version,filename,application_method FROM public.schema_migrations WHERE version='013';
