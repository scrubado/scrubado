-- SCRUBADO: CONSOLIDATED PRODUCTION SCHEMA BASELINE
-- Captured 2026-12-23 from user-supplied Neon PostgreSQL 18.7 metadata.
-- Standalone schema bootstrap for an EMPTY target database, PostgreSQL 18+.
-- This is ONE baseline file, not an incremental migration over production.
-- Do not put this in scripts/ alongside the existing numbered migrations.
-- Run the complete file as one operation in a new empty test database first.
-- Do not run this on current production or a Neon branch cloned with its tables.
-- No DROP, TRUNCATE, application records, passwords, seeds, or ledger rows.
-- A failure rolls back the transaction. If your editor leaves a failed transaction
-- open, issue ROLLBACK before doing anything else.
--
-- Captures: 18 tables, 187 columns, 240 constraints (including 131 NOT NULL),
-- 61 indexes (35 constraint-backed + 26 standalone), one function and one trigger.
-- Includes table/column comments and pgcrypto; plpgsql is required.
-- No sequences, views, partitions or row-security policies appeared in exports.
--
-- OWNERSHIP / PROVIDER SETTINGS
-- Source application objects are owned by neondb_owner, with default ACLs.
-- Restored objects belong to the executing role. Use your intended application
-- owner (neondb_owner on Neon), not a shared login or an unrelated administrator.
-- PUBLIC schema USAGE is preserved; PUBLIC schema CREATE is revoked.
-- Neon-managed cloud_admin -> neon_superuser default grants are NOT recreated.
-- Those are provider administration settings, not application migrations.
-- Existing target owner-specific default grants remain outside this baseline.
-- This file is a reconstruction of exported public-schema metadata, not a full
-- pg_dump, cluster-role backup, service configuration backup or data backup.
--
-- MIGRATION HISTORY / APPLICATION READINESS
-- schema_migrations is created EMPTY: old migration execution is not fabricated.
-- The existing recruitment readiness check requires a recorded 012 migration;
-- a fresh schema alone is therefore NOT enough to start the full application.
-- Service catalog rows and admin accounts also require separate provisioning.
-- Do NOT run the existing all-migrations runner after this baseline: it would
-- try to replay 001 onward. Runner cutover and adoption of existing production
-- must be implemented separately before archiving the old SQL files.
-- Existing production is not marked baselined by merely saving this file.
--
-- Sources: three Neon SQL metadata exports supplied on 2026-12-23.
-- PostgreSQL CREATE TABLE reference: https://www.postgresql.org/docs/18/sql-createtable.html

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SET LOCAL search_path = public;
SELECT pg_advisory_xact_lock(2026, 1009);

DO $baseline_guard$
BEGIN
  IF current_setting('server_version_num')::int < 180000 THEN
    RAISE EXCEPTION 'This baseline requires PostgreSQL 18 or newer';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','S','f')
  ) OR EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND NOT EXISTS (
      SELECT 1 FROM pg_depend dep
      WHERE dep.classid = 'pg_proc'::regclass AND dep.objid = p.oid AND dep.deptype = 'e'
    )
  ) THEN
    RAISE EXCEPTION 'Baseline refused: public schema contains existing application objects';
  END IF;
END;
$baseline_guard$;

CREATE SCHEMA IF NOT EXISTS public;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO PUBLIC;
CREATE EXTENSION IF NOT EXISTS plpgsql WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;

-- Source pgcrypto version 1.4. Use the compatible version supplied by the host.
DO $extension_guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
    WHERE e.extname='pgcrypto' AND n.nspname='public'
  ) THEN RAISE EXCEPTION 'pgcrypto must be installed in public'; END IF;
END;
$extension_guard$;


CREATE TABLE public."audit_logs" (
  "id" uuid DEFAULT gen_random_uuid() CONSTRAINT "audit_logs_id_not_null" NOT NULL,
  "actor_user_id" uuid,
  "action" character varying(120) CONSTRAINT "audit_logs_action_not_null" NOT NULL,
  "entity_type" character varying(120) CONSTRAINT "audit_logs_entity_type_not_null" NOT NULL,
  "entity_id" uuid,
  "old_values" jsonb,
  "new_values" jsonb,
  "ip_address" inet,
  "user_agent" text,
  "created_at" timestamp with time zone DEFAULT now() CONSTRAINT "audit_logs_created_at_not_null" NOT NULL
);


CREATE TABLE public."booking_approvals" (
  "booking_id" uuid CONSTRAINT "booking_approvals_booking_id_not_null" NOT NULL,
  "admin_user_id" uuid CONSTRAINT "booking_approvals_admin_user_id_not_null" NOT NULL,
  "approved_at" timestamp with time zone DEFAULT now() CONSTRAINT "booking_approvals_approved_at_not_null" NOT NULL,
  "crew_fingerprint" text CONSTRAINT "booking_approvals_crew_fingerprint_not_null" NOT NULL,
  "approved_price_cents" bigint CONSTRAINT "booking_approvals_approved_price_cents_not_null" NOT NULL,
  "customer_confirmed_at" timestamp with time zone,
  "customer_user_id" uuid
);


CREATE TABLE public."booking_cancellation_operations" (
  "id" uuid DEFAULT gen_random_uuid() CONSTRAINT "booking_cancellation_operations_id_not_null" NOT NULL,
  "booking_id" uuid CONSTRAINT "booking_cancellation_operations_booking_id_not_null" NOT NULL,
  "requested_by" uuid CONSTRAINT "booking_cancellation_operations_requested_by_not_null" NOT NULL,
  "status" character varying(20) DEFAULT 'pending'::character varying CONSTRAINT "booking_cancellation_operations_status_not_null" NOT NULL,
  "stripe_idempotency_key" uuid DEFAULT gen_random_uuid() CONSTRAINT "booking_cancellation_operations_stripe_idempotency_key_not_null" NOT NULL,
  "stripe_cancelled_at" timestamp with time zone,
  "completed_at" timestamp with time zone,
  "last_error" text,
  "created_at" timestamp with time zone DEFAULT now() CONSTRAINT "booking_cancellation_operations_created_at_not_null" NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() CONSTRAINT "booking_cancellation_operations_updated_at_not_null" NOT NULL
);


CREATE TABLE public."booking_cleaners" (
  "id" uuid DEFAULT gen_random_uuid() CONSTRAINT "booking_cleaners_id_not_null" NOT NULL,
  "booking_id" uuid CONSTRAINT "booking_cleaners_booking_id_not_null" NOT NULL,
  "cleaner_id" uuid CONSTRAINT "booking_cleaners_cleaner_id_not_null" NOT NULL,
  "crew_role" character varying(16) CONSTRAINT "booking_cleaners_crew_role_not_null" NOT NULL,
  "assignment_status" character varying(16) DEFAULT 'assigned'::character varying CONSTRAINT "booking_cleaners_assignment_status_not_null" NOT NULL,
  "payout_cents" bigint,
  "created_at" timestamp with time zone DEFAULT now() CONSTRAINT "booking_cleaners_created_at_not_null" NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() CONSTRAINT "booking_cleaners_updated_at_not_null" NOT NULL
);


CREATE TABLE public."bookings" (
  "id" uuid DEFAULT gen_random_uuid() CONSTRAINT "bookings_id_not_null" NOT NULL,
  "customer_id" uuid CONSTRAINT "bookings_customer_id_not_null" NOT NULL,
  "cleaner_id" uuid,
  "service_id" uuid CONSTRAINT "bookings_service_id_not_null" NOT NULL,
  "scheduled_date" date CONSTRAINT "bookings_scheduled_date_not_null" NOT NULL,
  "start_time" time without time zone CONSTRAINT "bookings_start_time_not_null" NOT NULL,
  "end_time" time without time zone,
  "address_line1" character varying(255) CONSTRAINT "bookings_address_line1_not_null" NOT NULL,
  "address_line2" character varying(255),
  "city" character varying(120) CONSTRAINT "bookings_city_not_null" NOT NULL,
  "state" character varying(120) CONSTRAINT "bookings_state_not_null" NOT NULL,
  "postal_code" character varying(30) CONSTRAINT "bookings_postal_code_not_null" NOT NULL,
  "country" character varying(80) DEFAULT 'US'::character varying,
  "status" character varying(50) DEFAULT 'requested'::character varying CONSTRAINT "bookings_status_not_null" NOT NULL,
  "quoted_price" numeric(10,2),
  "customer_notes" text,
  "cleaner_notes" text,
  "created_at" timestamp with time zone DEFAULT now() CONSTRAINT "bookings_created_at_not_null" NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() CONSTRAINT "bookings_updated_at_not_null" NOT NULL,
  "quote_id" uuid,
  "quoted_price_cents" bigint,
  "required_crew_size" smallint DEFAULT 1 CONSTRAINT "bookings_required_crew_size_not_null" NOT NULL
);


CREATE TABLE public."cleaner_application_files" (
  "id" uuid DEFAULT gen_random_uuid() CONSTRAINT "cleaner_application_files_id_not_null" NOT NULL,
  "application_id" uuid CONSTRAINT "cleaner_application_files_application_id_not_null" NOT NULL,
  "kind" text CONSTRAINT "cleaner_application_files_kind_not_null" NOT NULL,
  "object_key" text CONSTRAINT "cleaner_application_files_object_key_not_null" NOT NULL,
  "original_name" character varying(255) CONSTRAINT "cleaner_application_files_original_name_not_null" NOT NULL,
  "content_type" text CONSTRAINT "cleaner_application_files_content_type_not_null" NOT NULL,
  "size_bytes" integer CONSTRAINT "cleaner_application_files_size_bytes_not_null" NOT NULL,
  "state" text DEFAULT 'pending'::text CONSTRAINT "cleaner_application_files_state_not_null" NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() CONSTRAINT "cleaner_application_files_created_at_not_null" NOT NULL,
  "verified_at" timestamp with time zone
);


CREATE TABLE public."cleaner_application_verifications" (
  "id" uuid DEFAULT gen_random_uuid() CONSTRAINT "cleaner_application_verifications_id_not_null" NOT NULL,
  "application_id" uuid CONSTRAINT "cleaner_application_verifications_application_id_not_null" NOT NULL,
  "token_hash" text CONSTRAINT "cleaner_application_verifications_token_hash_not_null" NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() CONSTRAINT "cleaner_application_verifications_created_at_not_null" NOT NULL,
  "expires_at" timestamp with time zone CONSTRAINT "cleaner_application_verifications_expires_at_not_null" NOT NULL,
  "consumed_at" timestamp with time zone
);


CREATE TABLE public."cleaner_applications" (
  "id" uuid DEFAULT gen_random_uuid() CONSTRAINT "cleaner_applications_id_not_null" NOT NULL,
  "email" character varying(254) CONSTRAINT "cleaner_applications_email_not_null" NOT NULL,
  "status" text DEFAULT 'draft'::text CONSTRAINT "cleaner_applications_status_not_null" NOT NULL,
  "application_data" jsonb DEFAULT '{}'::jsonb CONSTRAINT "cleaner_applications_application_data_not_null" NOT NULL,
  "email_verified_at" timestamp with time zone,
  "submitted_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() CONSTRAINT "cleaner_applications_created_at_not_null" NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() CONSTRAINT "cleaner_applications_updated_at_not_null" NOT NULL
);


CREATE TABLE public."cleaner_availability" (
  "id" uuid DEFAULT gen_random_uuid() CONSTRAINT "cleaner_availability_id_not_null" NOT NULL,
  "cleaner_id" uuid CONSTRAINT "cleaner_availability_cleaner_id_not_null" NOT NULL,
  "available_date" date CONSTRAINT "cleaner_availability_available_date_not_null" NOT NULL,
  "start_time" time without time zone CONSTRAINT "cleaner_availability_start_time_not_null" NOT NULL,
  "end_time" time without time zone CONSTRAINT "cleaner_availability_end_time_not_null" NOT NULL,
  "is_available" boolean DEFAULT true CONSTRAINT "cleaner_availability_is_available_not_null" NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() CONSTRAINT "cleaner_availability_created_at_not_null" NOT NULL
);


CREATE TABLE public."cleaner_profiles" (
  "id" uuid DEFAULT gen_random_uuid() CONSTRAINT "cleaner_profiles_id_not_null" NOT NULL,
  "user_id" uuid CONSTRAINT "cleaner_profiles_user_id_not_null" NOT NULL,
  "bio" text,
  "service_radius_miles" integer,
  "hourly_rate" numeric(10,2),
  "years_experience" integer,
  "is_verified" boolean DEFAULT false CONSTRAINT "cleaner_profiles_is_verified_not_null" NOT NULL,
  "accepts_new_jobs" boolean DEFAULT true CONSTRAINT "cleaner_profiles_accepts_new_jobs_not_null" NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() CONSTRAINT "cleaner_profiles_created_at_not_null" NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() CONSTRAINT "cleaner_profiles_updated_at_not_null" NOT NULL
);


CREATE TABLE public."customer_profiles" (
  "id" uuid DEFAULT gen_random_uuid() CONSTRAINT "customer_profiles_id_not_null" NOT NULL,
  "user_id" uuid CONSTRAINT "customer_profiles_user_id_not_null" NOT NULL,
  "address_line1" character varying(255),
  "address_line2" character varying(255),
  "city" character varying(120),
  "state" character varying(120),
  "postal_code" character varying(30),
  "country" character varying(80) DEFAULT 'US'::character varying,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() CONSTRAINT "customer_profiles_created_at_not_null" NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() CONSTRAINT "customer_profiles_updated_at_not_null" NOT NULL
);


CREATE TABLE public."payment_refunds" (
  "id" uuid DEFAULT gen_random_uuid() CONSTRAINT "payment_refunds_id_not_null" NOT NULL,
  "payment_id" uuid CONSTRAINT "payment_refunds_payment_id_not_null" NOT NULL,
  "requested_by" uuid CONSTRAINT "payment_refunds_requested_by_not_null" NOT NULL,
  "amount_cents" bigint CONSTRAINT "payment_refunds_amount_cents_not_null" NOT NULL,
  "currency" character varying(3) DEFAULT 'usd'::character varying CONSTRAINT "payment_refunds_currency_not_null" NOT NULL,
  "stripe_refund_id" text,
  "idempotency_key" uuid DEFAULT gen_random_uuid() CONSTRAINT "payment_refunds_idempotency_key_not_null" NOT NULL,
  "status" character varying(20) DEFAULT 'pending'::character varying CONSTRAINT "payment_refunds_status_not_null" NOT NULL,
  "reason" text DEFAULT 'customer_cancellation'::text CONSTRAINT "payment_refunds_reason_not_null" NOT NULL,
  "last_error" text,
  "created_at" timestamp with time zone DEFAULT now() CONSTRAINT "payment_refunds_created_at_not_null" NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() CONSTRAINT "payment_refunds_updated_at_not_null" NOT NULL,
  "completed_at" timestamp with time zone
);


CREATE TABLE public."payments" (
  "id" uuid DEFAULT gen_random_uuid() CONSTRAINT "payments_id_not_null" NOT NULL,
  "booking_id" uuid CONSTRAINT "payments_booking_id_not_null" NOT NULL,
  "customer_id" uuid CONSTRAINT "payments_customer_id_not_null" NOT NULL,
  "stripe_payment_intent_id" text,
  "amount_cents" bigint CONSTRAINT "payments_amount_cents_not_null" NOT NULL,
  "currency" character varying(3) DEFAULT 'usd'::character varying CONSTRAINT "payments_currency_not_null" NOT NULL,
  "status" character varying(32) DEFAULT 'pending'::character varying CONSTRAINT "payments_status_not_null" NOT NULL,
  "idempotency_key" uuid DEFAULT gen_random_uuid() CONSTRAINT "payments_idempotency_key_not_null" NOT NULL,
  "stripe_last_event_id" text,
  "created_at" timestamp with time zone DEFAULT now() CONSTRAINT "payments_created_at_not_null" NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() CONSTRAINT "payments_updated_at_not_null" NOT NULL,
  "paid_at" timestamp with time zone
);


CREATE TABLE public."quotes" (
  "id" uuid DEFAULT gen_random_uuid() CONSTRAINT "quotes_id_not_null" NOT NULL,
  "customer_id" uuid,
  "service_id" uuid CONSTRAINT "quotes_service_id_not_null" NOT NULL,
  "service_code" character varying(32) CONSTRAINT "quotes_service_code_not_null" NOT NULL,
  "pricing_version" character varying(32) DEFAULT '1.0'::character varying CONSTRAINT "quotes_pricing_version_not_null" NOT NULL,
  "currency" character(3) DEFAULT 'USD'::bpchar CONSTRAINT "quotes_currency_not_null" NOT NULL,
  "state" character(2) CONSTRAINT "quotes_state_not_null" NOT NULL,
  "postal_code" character varying(10) CONSTRAINT "quotes_postal_code_not_null" NOT NULL,
  "square_feet" integer CONSTRAINT "quotes_square_feet_not_null" NOT NULL,
  "full_baths" integer CONSTRAINT "quotes_full_baths_not_null" NOT NULL,
  "half_baths" integer DEFAULT 0 CONSTRAINT "quotes_half_baths_not_null" NOT NULL,
  "frequency" character varying(16) CONSTRAINT "quotes_frequency_not_null" NOT NULL,
  "addon_selections" jsonb DEFAULT '[]'::jsonb CONSTRAINT "quotes_addon_selections_not_null" NOT NULL,
  "drive_surcharge_applied" boolean DEFAULT false CONSTRAINT "quotes_drive_surcharge_applied_not_null" NOT NULL,
  "pricing_breakdown" jsonb CONSTRAINT "quotes_pricing_breakdown_not_null" NOT NULL,
  "customer_total_cents" bigint CONSTRAINT "quotes_customer_total_cents_not_null" NOT NULL,
  "cleaner_total_cents" bigint CONSTRAINT "quotes_cleaner_total_cents_not_null" NOT NULL,
  "status" character varying(16) DEFAULT 'active'::character varying CONSTRAINT "quotes_status_not_null" NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() CONSTRAINT "quotes_created_at_not_null" NOT NULL,
  "expires_at" timestamp with time zone DEFAULT (now() + '00:30:00'::interval) CONSTRAINT "quotes_expires_at_not_null" NOT NULL,
  "used_at" timestamp with time zone
);


CREATE TABLE public."schema_migrations" (
  "version" character varying(255) CONSTRAINT "schema_migrations_version_not_null" NOT NULL,
  "checksum" character varying(64) CONSTRAINT "schema_migrations_checksum_not_null" NOT NULL,
  "filename" character varying(255) CONSTRAINT "schema_migrations_filename_not_null" NOT NULL,
  "applied_at" timestamp with time zone DEFAULT now() CONSTRAINT "schema_migrations_applied_at_not_null" NOT NULL,
  "application_method" character varying(50) CONSTRAINT "schema_migrations_application_method_not_null" NOT NULL,
  "verification_notes" text
);


CREATE TABLE public."services" (
  "id" uuid DEFAULT gen_random_uuid() CONSTRAINT "services_id_not_null" NOT NULL,
  "name" character varying(120) CONSTRAINT "services_name_not_null" NOT NULL,
  "description" text,
  "base_price" numeric(10,2),
  "estimated_minutes" integer,
  "is_active" boolean DEFAULT true CONSTRAINT "services_is_active_not_null" NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() CONSTRAINT "services_created_at_not_null" NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() CONSTRAINT "services_updated_at_not_null" NOT NULL,
  "code" character varying(50),
  "multiplier" numeric(5,2)
);


CREATE TABLE public."stripe_webhook_events" (
  "id" uuid DEFAULT gen_random_uuid() CONSTRAINT "stripe_webhook_events_id_not_null" NOT NULL,
  "stripe_event_id" text CONSTRAINT "stripe_webhook_events_stripe_event_id_not_null" NOT NULL,
  "event_type" text CONSTRAINT "stripe_webhook_events_event_type_not_null" NOT NULL,
  "stripe_payment_intent_id" text,
  "processed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() CONSTRAINT "stripe_webhook_events_created_at_not_null" NOT NULL
);


CREATE TABLE public."users" (
  "id" uuid DEFAULT gen_random_uuid() CONSTRAINT "users_id_not_null" NOT NULL,
  "email" character varying(255) CONSTRAINT "users_email_not_null" NOT NULL,
  "password_hash" text,
  "role" character varying(50) CONSTRAINT "users_role_not_null" NOT NULL,
  "first_name" character varying(100),
  "last_name" character varying(100),
  "phone" character varying(50),
  "status" character varying(50) DEFAULT 'active'::character varying CONSTRAINT "users_status_not_null" NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() CONSTRAINT "users_created_at_not_null" NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() CONSTRAINT "users_updated_at_not_null" NOT NULL
);


-- Check constraints

ALTER TABLE public."booking_approvals" ADD CONSTRAINT "booking_approvals_approved_price_cents_check" CHECK ((approved_price_cents > 0));

ALTER TABLE public."booking_approvals" ADD CONSTRAINT "customer_confirmation_pair" CHECK ((((customer_confirmed_at IS NULL) AND (customer_user_id IS NULL)) OR ((customer_confirmed_at IS NOT NULL) AND (customer_user_id IS NOT NULL))));

ALTER TABLE public."booking_cancellation_operations" ADD CONSTRAINT "booking_cancellation_operations_status_check" CHECK (((status)::text = ANY ((ARRAY['pending'::character varying, 'processing'::character varying, 'completed'::character varying, 'failed'::character varying])::text[])));

ALTER TABLE public."booking_cleaners" ADD CONSTRAINT "booking_cleaners_assignment_status_check" CHECK (((assignment_status)::text = ANY ((ARRAY['assigned'::character varying, 'removed'::character varying])::text[])));

ALTER TABLE public."booking_cleaners" ADD CONSTRAINT "booking_cleaners_crew_role_check" CHECK (((crew_role)::text = ANY ((ARRAY['lead'::character varying, 'second'::character varying])::text[])));

ALTER TABLE public."booking_cleaners" ADD CONSTRAINT "booking_cleaners_valid_payout" CHECK (((payout_cents IS NULL) OR (payout_cents >= 0)));

ALTER TABLE public."bookings" ADD CONSTRAINT "bookings_quote_price_paired" CHECK (((quote_id IS NULL) = (quoted_price_cents IS NULL)));

ALTER TABLE public."bookings" ADD CONSTRAINT "bookings_quoted_price_cents_nonnegative" CHECK (((quoted_price_cents IS NULL) OR (quoted_price_cents >= 0)));

ALTER TABLE public."bookings" ADD CONSTRAINT "bookings_required_crew_size_check" CHECK ((required_crew_size = ANY (ARRAY[1, 2])));

ALTER TABLE public."bookings" ADD CONSTRAINT "bookings_status_check" CHECK (((status)::text = ANY ((ARRAY['requested'::character varying, 'accepted'::character varying, 'confirmed'::character varying, 'in_progress'::character varying, 'completed'::character varying, 'cancelled'::character varying, 'declined'::character varying])::text[])));

ALTER TABLE public."cleaner_application_files" ADD CONSTRAINT "cleaner_application_files_kind_check" CHECK ((kind = ANY (ARRAY['headshot'::text, 'resume'::text])));

ALTER TABLE public."cleaner_application_files" ADD CONSTRAINT "cleaner_application_files_object_key_check" CHECK ((((length(object_key) >= 1) AND (length(object_key) <= 512)) AND (object_key ~~ 'applications/%'::text) AND (POSITION(('..'::text) IN (object_key)) = 0)));

ALTER TABLE public."cleaner_application_files" ADD CONSTRAINT "cleaner_application_files_original_name_check" CHECK ((length(btrim((original_name)::text)) > 0));

ALTER TABLE public."cleaner_application_files" ADD CONSTRAINT "cleaner_application_files_size_bytes_check" CHECK (((size_bytes >= 1) AND (size_bytes <= 5242880)));

ALTER TABLE public."cleaner_application_files" ADD CONSTRAINT "cleaner_application_files_state_check" CHECK ((state = ANY (ARRAY['pending'::text, 'ready'::text, 'rejected'::text])));

ALTER TABLE public."cleaner_application_files" ADD CONSTRAINT "cleaner_file_content_type" CHECK ((((kind = 'headshot'::text) AND (content_type = ANY (ARRAY['image/jpeg'::text, 'image/png'::text, 'image/webp'::text]))) OR ((kind = 'resume'::text) AND (content_type = ANY (ARRAY['application/pdf'::text, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'::text])))));

ALTER TABLE public."cleaner_application_files" ADD CONSTRAINT "cleaner_file_verified_state" CHECK ((((state = 'ready'::text) AND (verified_at IS NOT NULL)) OR ((state <> 'ready'::text) AND (verified_at IS NULL))));

ALTER TABLE public."cleaner_application_verifications" ADD CONSTRAINT "cleaner_application_verifications_token_hash_check" CHECK ((token_hash ~ '^[0-9a-f]{64}$'::text));

ALTER TABLE public."cleaner_application_verifications" ADD CONSTRAINT "cleaner_verification_consumption" CHECK (((consumed_at IS NULL) OR ((consumed_at >= created_at) AND (consumed_at <= expires_at))));

ALTER TABLE public."cleaner_application_verifications" ADD CONSTRAINT "cleaner_verification_expiry" CHECK ((expires_at > created_at));

ALTER TABLE public."cleaner_applications" ADD CONSTRAINT "cleaner_application_email_normalized" CHECK ((((email)::text = lower(btrim((email)::text))) AND ((email)::text ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'::text)));

ALTER TABLE public."cleaner_applications" ADD CONSTRAINT "cleaner_application_submission_state" CHECK ((((status <> 'submitted'::text) OR (submitted_at IS NOT NULL)) AND ((submitted_at IS NULL) OR (email_verified_at IS NOT NULL)) AND ((status <> 'draft'::text) OR (submitted_at IS NULL))));

ALTER TABLE public."cleaner_applications" ADD CONSTRAINT "cleaner_applications_application_data_check" CHECK ((jsonb_typeof(application_data) = 'object'::text));

ALTER TABLE public."cleaner_applications" ADD CONSTRAINT "cleaner_applications_status_check" CHECK ((status = ANY (ARRAY['draft'::text, 'submitted'::text, 'withdrawn'::text])));

ALTER TABLE public."cleaner_availability" ADD CONSTRAINT "valid_availability_window" CHECK ((end_time > start_time));

ALTER TABLE public."payment_refunds" ADD CONSTRAINT "payment_refunds_amount_cents_check" CHECK ((amount_cents > 0));

ALTER TABLE public."payment_refunds" ADD CONSTRAINT "payment_refunds_currency_check" CHECK (((currency)::text = 'usd'::text));

ALTER TABLE public."payment_refunds" ADD CONSTRAINT "payment_refunds_status_check" CHECK (((status)::text = ANY ((ARRAY['pending'::character varying, 'processing'::character varying, 'succeeded'::character varying, 'failed'::character varying, 'canceled'::character varying])::text[])));

ALTER TABLE public."payments" ADD CONSTRAINT "payments_amount_cents_check" CHECK ((amount_cents > 0));

ALTER TABLE public."payments" ADD CONSTRAINT "payments_currency_check" CHECK (((currency)::text = 'usd'::text));

ALTER TABLE public."payments" ADD CONSTRAINT "payments_status_check" CHECK (((status)::text = ANY ((ARRAY['pending'::character varying, 'requires_payment_method'::character varying, 'requires_action'::character varying, 'processing'::character varying, 'requires_capture'::character varying, 'succeeded'::character varying, 'failed'::character varying, 'cancelled'::character varying])::text[])));

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_addon_selections_check" CHECK ((jsonb_typeof(addon_selections) = 'array'::text));

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_cleaner_total_cents_check" CHECK ((cleaner_total_cents >= 0));

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_currency_check" CHECK ((currency = 'USD'::bpchar));

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_customer_total_cents_check" CHECK ((customer_total_cents >= 0));

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_expiry_after_creation" CHECK ((expires_at > created_at));

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_frequency_check" CHECK (((frequency)::text = ANY ((ARRAY['once'::character varying, 'weekly'::character varying, 'biweekly'::character varying, 'monthly'::character varying])::text[])));

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_full_baths_check" CHECK ((full_baths >= 1));

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_half_baths_check" CHECK ((half_baths >= 0));

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_postal_code_check" CHECK ((((postal_code)::text ~ '^[0-9]{5}$'::text) AND ((postal_code)::text <> '02807'::text)));

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_pricing_breakdown_check" CHECK ((jsonb_typeof(pricing_breakdown) = 'object'::text));

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_square_feet_check" CHECK (((square_feet >= 1) AND (square_feet <= 4000)));

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_state_check" CHECK ((state = ANY (ARRAY['RI'::bpchar, 'MA'::bpchar])));

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_status_check" CHECK (((status)::text = ANY ((ARRAY['active'::character varying, 'used'::character varying, 'cancelled'::character varying])::text[])));

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_used_timestamp_consistency" CHECK (((((status)::text = 'used'::text) AND (used_at IS NOT NULL)) OR (((status)::text <> 'used'::text) AND (used_at IS NULL))));

ALTER TABLE public."schema_migrations" ADD CONSTRAINT "schema_migrations_application_method_check" CHECK (((application_method)::text = ANY ((ARRAY['executed'::character varying, 'baseline_verified'::character varying])::text[])));

ALTER TABLE public."schema_migrations" ADD CONSTRAINT "schema_migrations_check" CHECK ((((application_method)::text <> 'baseline_verified'::text) OR (verification_notes IS NOT NULL)));

ALTER TABLE public."schema_migrations" ADD CONSTRAINT "schema_migrations_checksum_check" CHECK (((checksum)::text ~ '^[0-9a-f]{64}$'::text));

ALTER TABLE public."schema_migrations" ADD CONSTRAINT "schema_migrations_version_check" CHECK (((version)::text ~ '^[0-9]{3}$'::text));

ALTER TABLE public."users" ADD CONSTRAINT "users_role_check" CHECK (((role)::text = ANY ((ARRAY['customer'::character varying, 'cleaner'::character varying, 'admin'::character varying])::text[])));

ALTER TABLE public."users" ADD CONSTRAINT "users_status_check" CHECK (((status)::text = ANY ((ARRAY['active'::character varying, 'inactive'::character varying, 'suspended'::character varying])::text[])));

-- Primary keys

ALTER TABLE public."audit_logs" ADD CONSTRAINT "audit_logs_pkey" PRIMARY KEY (id);

ALTER TABLE public."booking_approvals" ADD CONSTRAINT "booking_approvals_pkey" PRIMARY KEY (booking_id);

ALTER TABLE public."booking_cancellation_operations" ADD CONSTRAINT "booking_cancellation_operations_pkey" PRIMARY KEY (id);

ALTER TABLE public."booking_cleaners" ADD CONSTRAINT "booking_cleaners_pkey" PRIMARY KEY (id);

ALTER TABLE public."bookings" ADD CONSTRAINT "bookings_pkey" PRIMARY KEY (id);

ALTER TABLE public."cleaner_application_files" ADD CONSTRAINT "cleaner_application_files_pkey" PRIMARY KEY (id);

ALTER TABLE public."cleaner_application_verifications" ADD CONSTRAINT "cleaner_application_verifications_pkey" PRIMARY KEY (id);

ALTER TABLE public."cleaner_applications" ADD CONSTRAINT "cleaner_applications_pkey" PRIMARY KEY (id);

ALTER TABLE public."cleaner_availability" ADD CONSTRAINT "cleaner_availability_pkey" PRIMARY KEY (id);

ALTER TABLE public."cleaner_profiles" ADD CONSTRAINT "cleaner_profiles_pkey" PRIMARY KEY (id);

ALTER TABLE public."customer_profiles" ADD CONSTRAINT "customer_profiles_pkey" PRIMARY KEY (id);

ALTER TABLE public."payment_refunds" ADD CONSTRAINT "payment_refunds_pkey" PRIMARY KEY (id);

ALTER TABLE public."payments" ADD CONSTRAINT "payments_pkey" PRIMARY KEY (id);

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_pkey" PRIMARY KEY (id);

ALTER TABLE public."schema_migrations" ADD CONSTRAINT "schema_migrations_pkey" PRIMARY KEY (version);

ALTER TABLE public."services" ADD CONSTRAINT "services_pkey" PRIMARY KEY (id);

ALTER TABLE public."stripe_webhook_events" ADD CONSTRAINT "stripe_webhook_events_pkey" PRIMARY KEY (id);

ALTER TABLE public."users" ADD CONSTRAINT "users_pkey" PRIMARY KEY (id);

-- Unique constraints

ALTER TABLE public."booking_cancellation_operations" ADD CONSTRAINT "booking_cancellation_operations_booking_id_key" UNIQUE (booking_id);

ALTER TABLE public."booking_cancellation_operations" ADD CONSTRAINT "booking_cancellation_operations_stripe_idempotency_key_key" UNIQUE (stripe_idempotency_key);

ALTER TABLE public."cleaner_application_files" ADD CONSTRAINT "cleaner_application_files_application_id_kind_key" UNIQUE (application_id, kind);

ALTER TABLE public."cleaner_application_files" ADD CONSTRAINT "cleaner_application_files_object_key_key" UNIQUE (object_key);

ALTER TABLE public."cleaner_application_verifications" ADD CONSTRAINT "cleaner_application_verifications_token_hash_key" UNIQUE (token_hash);

ALTER TABLE public."cleaner_applications" ADD CONSTRAINT "cleaner_applications_email_key" UNIQUE (email);

ALTER TABLE public."cleaner_availability" ADD CONSTRAINT "unique_cleaner_availability" UNIQUE (cleaner_id, available_date, start_time, end_time);

ALTER TABLE public."cleaner_profiles" ADD CONSTRAINT "cleaner_profiles_user_id_key" UNIQUE (user_id);

ALTER TABLE public."customer_profiles" ADD CONSTRAINT "customer_profiles_user_id_key" UNIQUE (user_id);

ALTER TABLE public."payment_refunds" ADD CONSTRAINT "payment_refunds_idempotency_key_key" UNIQUE (idempotency_key);

ALTER TABLE public."payment_refunds" ADD CONSTRAINT "payment_refunds_one_full_refund" UNIQUE (payment_id);

ALTER TABLE public."payment_refunds" ADD CONSTRAINT "payment_refunds_stripe_refund_id_key" UNIQUE (stripe_refund_id);

ALTER TABLE public."payments" ADD CONSTRAINT "payments_idempotency_key_key" UNIQUE (idempotency_key);

ALTER TABLE public."payments" ADD CONSTRAINT "payments_stripe_payment_intent_id_key" UNIQUE (stripe_payment_intent_id);

ALTER TABLE public."services" ADD CONSTRAINT "services_name_key" UNIQUE (name);

ALTER TABLE public."stripe_webhook_events" ADD CONSTRAINT "stripe_webhook_events_stripe_event_id_key" UNIQUE (stripe_event_id);

ALTER TABLE public."users" ADD CONSTRAINT "users_email_key" UNIQUE (email);

-- Foreign keys (after referenced keys exist)

ALTER TABLE public."audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_fkey" FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE RESTRICT;

ALTER TABLE public."booking_approvals" ADD CONSTRAINT "booking_approvals_admin_user_id_fkey" FOREIGN KEY (admin_user_id) REFERENCES users(id);

ALTER TABLE public."booking_approvals" ADD CONSTRAINT "booking_approvals_booking_id_fkey" FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE RESTRICT;

ALTER TABLE public."booking_approvals" ADD CONSTRAINT "booking_approvals_customer_user_id_fkey" FOREIGN KEY (customer_user_id) REFERENCES users(id);

ALTER TABLE public."booking_cancellation_operations" ADD CONSTRAINT "booking_cancellation_operations_booking_id_fkey" FOREIGN KEY (booking_id) REFERENCES bookings(id);

ALTER TABLE public."booking_cancellation_operations" ADD CONSTRAINT "booking_cancellation_operations_requested_by_fkey" FOREIGN KEY (requested_by) REFERENCES users(id);

ALTER TABLE public."booking_cleaners" ADD CONSTRAINT "booking_cleaners_booking_id_fkey" FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE;

ALTER TABLE public."booking_cleaners" ADD CONSTRAINT "booking_cleaners_cleaner_id_fkey" FOREIGN KEY (cleaner_id) REFERENCES cleaner_profiles(id) ON DELETE RESTRICT;

ALTER TABLE public."bookings" ADD CONSTRAINT "bookings_cleaner_id_fkey" FOREIGN KEY (cleaner_id) REFERENCES cleaner_profiles(id) ON DELETE SET NULL;

ALTER TABLE public."bookings" ADD CONSTRAINT "bookings_customer_id_fkey" FOREIGN KEY (customer_id) REFERENCES customer_profiles(id) ON DELETE RESTRICT;

ALTER TABLE public."bookings" ADD CONSTRAINT "bookings_quote_id_fkey" FOREIGN KEY (quote_id) REFERENCES quotes(id) ON DELETE RESTRICT;

ALTER TABLE public."bookings" ADD CONSTRAINT "bookings_service_id_fkey" FOREIGN KEY (service_id) REFERENCES services(id) ON DELETE RESTRICT;

ALTER TABLE public."cleaner_application_files" ADD CONSTRAINT "cleaner_application_files_application_id_fkey" FOREIGN KEY (application_id) REFERENCES cleaner_applications(id) ON DELETE CASCADE;

ALTER TABLE public."cleaner_application_verifications" ADD CONSTRAINT "cleaner_application_verifications_application_id_fkey" FOREIGN KEY (application_id) REFERENCES cleaner_applications(id) ON DELETE CASCADE;

ALTER TABLE public."cleaner_availability" ADD CONSTRAINT "cleaner_availability_cleaner_id_fkey" FOREIGN KEY (cleaner_id) REFERENCES cleaner_profiles(id) ON DELETE CASCADE;

ALTER TABLE public."cleaner_profiles" ADD CONSTRAINT "cleaner_profiles_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE public."customer_profiles" ADD CONSTRAINT "customer_profiles_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE public."payment_refunds" ADD CONSTRAINT "payment_refunds_payment_id_fkey" FOREIGN KEY (payment_id) REFERENCES payments(id);

ALTER TABLE public."payment_refunds" ADD CONSTRAINT "payment_refunds_requested_by_fkey" FOREIGN KEY (requested_by) REFERENCES users(id);

ALTER TABLE public."payments" ADD CONSTRAINT "payments_booking_id_fkey" FOREIGN KEY (booking_id) REFERENCES bookings(id);

ALTER TABLE public."payments" ADD CONSTRAINT "payments_customer_id_fkey" FOREIGN KEY (customer_id) REFERENCES customer_profiles(id);

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_customer_id_fkey" FOREIGN KEY (customer_id) REFERENCES users(id) ON DELETE RESTRICT;

ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_service_id_fkey" FOREIGN KEY (service_id) REFERENCES services(id) ON DELETE RESTRICT;


-- Standalone indexes; primary/unique constraints created their own indexes.

CREATE INDEX idx_audit_logs_actor ON public.audit_logs USING btree (actor_user_id);

CREATE INDEX idx_audit_logs_created ON public.audit_logs USING btree (created_at DESC);

CREATE INDEX idx_audit_logs_entity ON public.audit_logs USING btree (entity_type, entity_id);

CREATE INDEX booking_cancellation_status_idx ON public.booking_cancellation_operations USING btree (status);

CREATE UNIQUE INDEX booking_cleaners_active_booking_cleaner_uidx ON public.booking_cleaners USING btree (booking_id, cleaner_id) WHERE ((assignment_status)::text = 'assigned'::text);

CREATE UNIQUE INDEX booking_cleaners_active_booking_role_uidx ON public.booking_cleaners USING btree (booking_id, crew_role) WHERE ((assignment_status)::text = 'assigned'::text);

CREATE INDEX booking_cleaners_booking_id_idx ON public.booking_cleaners USING btree (booking_id);

CREATE INDEX booking_cleaners_cleaner_id_idx ON public.booking_cleaners USING btree (cleaner_id);

CREATE UNIQUE INDEX booking_cleaners_unique_active_cleaner ON public.booking_cleaners USING btree (booking_id, cleaner_id) WHERE ((assignment_status)::text = 'assigned'::text);

CREATE UNIQUE INDEX booking_cleaners_unique_active_lead ON public.booking_cleaners USING btree (booking_id) WHERE (((crew_role)::text = 'lead'::text) AND ((assignment_status)::text = 'assigned'::text));

CREATE UNIQUE INDEX booking_cleaners_unique_active_second ON public.booking_cleaners USING btree (booking_id) WHERE (((crew_role)::text = 'second'::text) AND ((assignment_status)::text = 'assigned'::text));

CREATE UNIQUE INDEX bookings_quote_id_unique_idx ON public.bookings USING btree (quote_id);

CREATE INDEX idx_bookings_cleaner ON public.bookings USING btree (cleaner_id);

CREATE INDEX idx_bookings_customer ON public.bookings USING btree (customer_id);

CREATE INDEX idx_bookings_status ON public.bookings USING btree (status);

CREATE INDEX cleaner_application_verifications_application_idx ON public.cleaner_application_verifications USING btree (application_id);

CREATE INDEX cleaner_applications_status_created_idx ON public.cleaner_applications USING btree (status, created_at DESC);

CREATE INDEX idx_cleaner_availability_cleaner_date ON public.cleaner_availability USING btree (cleaner_id, available_date);

CREATE INDEX payment_refunds_status_idx ON public.payment_refunds USING btree (status);

CREATE UNIQUE INDEX payments_booking_unique ON public.payments USING btree (booking_id);

CREATE INDEX payments_status_idx ON public.payments USING btree (status);

CREATE INDEX quotes_active_expiry_idx ON public.quotes USING btree (expires_at) WHERE ((status)::text = 'active'::text);

CREATE INDEX quotes_customer_created_idx ON public.quotes USING btree (customer_id, created_at DESC) WHERE (customer_id IS NOT NULL);

CREATE INDEX stripe_webhook_events_intent_idx ON public.stripe_webhook_events USING btree (stripe_payment_intent_id);

CREATE INDEX idx_users_email ON public.users USING btree (email);

CREATE INDEX idx_users_role ON public.users USING btree (role);


-- Audit log append-only enforcement.

CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    RAISE EXCEPTION
        'Scrubado audit logs are append-only';
END;
$function$;

CREATE TRIGGER audit_logs_immutable BEFORE DELETE OR UPDATE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();

ALTER TABLE public."audit_logs" ENABLE TRIGGER "audit_logs_immutable";


-- Captured comments.

COMMENT ON TABLE public."booking_cleaners" IS 'Cleaner assignments per booking; lead accepts a job and Scrubado assigns the second cleaner when required.';

COMMENT ON TABLE public."cleaner_application_files" IS 'Private R2 object metadata. Ready requires backend validation of uploaded bytes. Deleting metadata does not delete R2 objects; cleanup is handled by the service.';

COMMENT ON TABLE public."cleaner_applications" IS 'Recruitment drafts and submissions; does not grant cleaner eligibility. Backend validates all application fields and required uploads.';

COMMENT ON TABLE public."quotes" IS 'Server-calculated price snapshots. Expired means status=active and expires_at <= now(); no automatic status change is required.';

COMMENT ON COLUMN public."booking_cleaners"."payout_cents" IS 'Per-cleaner share in integer cents; API calculates 60% lead / 40% second for two-cleaner jobs.';

COMMENT ON COLUMN public."bookings"."quote_id" IS 'Persisted quote consumed to create this booking; unique per booking.';

COMMENT ON COLUMN public."bookings"."quoted_price_cents" IS 'Customer total from the locked, unexpired quote, stored as integer USD cents.';

COMMENT ON COLUMN public."bookings"."required_crew_size" IS 'Required crew size (1 or 2), chosen by Scrubado scheduling rules.';


-- All source application tables have RLS disabled and no explicit ACL entries.
-- Ownership defaults are retained. No new application grants are introduced.
COMMIT;

SELECT 'Baseline schema created; migration runner adoption and seed data still required.' AS result;

-- LOCAL VALIDATION (2026-12-23; no live database accessed)
-- Engine: PostgreSQL 18.3 (PGlite 0.4.6) on wasm32-unknown-linux-gnu, compiled by emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) 3.1.74 (1092ec30a3fb1d46b1782ff1b4db5094d3d06ae5), 32-bit
-- PASS: full baseline restores in an empty database.
-- PASS: 187 exact column types, positions, nullability and defaults match.
-- PASS: all 240 constraints match; 12 exported CHECK definitions reparsed in isolated tables to normalize PostgreSQL expression rendering.
-- PASS: all 61 indexes match, without duplicate constraint-backed indexes.
-- PASS: trigger definition and enablement match.
-- PASS: audit function definition matches.
-- PASS: table comments match.
-- PASS: column comments match.
-- PASS: all 18 tables empty, including migration ledger.
-- PASS: audit function rejects updates and deletes.
-- PASS: repeated execution refuses existing schema without modifying tables.
-- PASS: pre-existing unrelated table and record remain intact.
-- Local validation used PostgreSQL 18.3/PGlite; source was Neon PostgreSQL 18.7.
-- A restore test on an empty Neon PostgreSQL 18 database is still recommended
-- before integrating this baseline with the project migration runner.
