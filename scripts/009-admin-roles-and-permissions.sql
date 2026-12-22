
-- SCRUBADO
-- Migration 009: Administrator Role Expansion
--
-- Preserve existing accounts and authentication.
-- Introduce super_admin and business_admin roles.
-- Do not promote or activate accounts yet.

ALTER TABLE public.users
DROP CONSTRAINT users_role_check;

ALTER TABLE public.users
ADD CONSTRAINT users_role_check
CHECK (
    role IN (
        'customer',
        'cleaner',
        'admin',
        'super_admin',
        'business_admin'
    )
);

COMMENT ON COLUMN public.users.role IS
'Application access role. Business approval authority is managed separately.';
