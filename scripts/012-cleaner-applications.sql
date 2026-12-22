-- Additive recruitment storage. Independent of migration 011.
-- The migration runner owns the transaction. No account activation or role changes.
CREATE TABLE public.cleaner_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email varchar(254) NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'submitted', 'withdrawn')),
  application_data jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(application_data) = 'object'),
  email_verified_at timestamptz,
  submitted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cleaner_application_email_normalized CHECK (
    email = lower(btrim(email)) AND
    email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
  ),
  CONSTRAINT cleaner_application_submission_state CHECK (
    (status <> 'submitted' OR submitted_at IS NOT NULL) AND
    (submitted_at IS NULL OR email_verified_at IS NOT NULL) AND
    (status <> 'draft' OR submitted_at IS NULL)
  )
);

CREATE INDEX cleaner_applications_status_created_idx
  ON public.cleaner_applications (status, created_at DESC);

-- Raw verification tokens must never be stored here.
-- The backend creates a random token, stores its SHA-256 digest and sends the link.
CREATE TABLE public.cleaner_application_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES public.cleaner_applications(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CONSTRAINT cleaner_verification_expiry CHECK (expires_at > created_at),
  CONSTRAINT cleaner_verification_consumption CHECK (
    consumed_at IS NULL OR (consumed_at >= created_at AND consumed_at <= expires_at)
  )
);

CREATE INDEX cleaner_application_verifications_application_idx
  ON public.cleaner_application_verifications (application_id);

-- Object bytes stay in the private R2 bucket. Do not store signed URLs.
CREATE TABLE public.cleaner_application_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES public.cleaner_applications(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('headshot', 'resume')),
  object_key text NOT NULL UNIQUE CHECK (
    length(object_key) BETWEEN 1 AND 512 AND
    object_key LIKE 'applications/%' AND
    position('..' in object_key) = 0
  ),
  original_name varchar(255) NOT NULL CHECK (length(btrim(original_name)) > 0),
  content_type text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'ready', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz,
  UNIQUE (application_id, kind),
  CONSTRAINT cleaner_file_content_type CHECK (
    (kind = 'headshot' AND content_type IN ('image/jpeg', 'image/png', 'image/webp')) OR
    (kind = 'resume' AND content_type IN (
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ))
  ),
  CONSTRAINT cleaner_file_verified_state CHECK (
    (state = 'ready' AND verified_at IS NOT NULL) OR
    (state <> 'ready' AND verified_at IS NULL)
  )
);

COMMENT ON TABLE public.cleaner_applications IS
  'Recruitment drafts and submissions; does not grant cleaner eligibility. Backend validates all application fields and required uploads.';
COMMENT ON TABLE public.cleaner_application_files IS
  'Private R2 object metadata. Ready requires backend validation of uploaded bytes. Deleting metadata does not delete R2 objects; cleanup is handled by the service.';
