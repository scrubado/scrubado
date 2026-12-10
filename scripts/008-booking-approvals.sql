-- Additive Phase 2 approval state. No payments, booking status changes, or migrations of existing data.
CREATE TABLE IF NOT EXISTS public.booking_approvals (
  booking_id uuid PRIMARY KEY REFERENCES public.bookings(id) ON DELETE RESTRICT,
  admin_user_id uuid NOT NULL REFERENCES public.users(id),
  approved_at timestamptz NOT NULL DEFAULT now(),
  crew_fingerprint text NOT NULL,
  approved_price_cents bigint NOT NULL CHECK (approved_price_cents > 0),
  customer_confirmed_at timestamptz,
  customer_user_id uuid REFERENCES public.users(id),
  CONSTRAINT customer_confirmation_pair CHECK (
    (customer_confirmed_at IS NULL AND customer_user_id IS NULL) OR
    (customer_confirmed_at IS NOT NULL AND customer_user_id IS NOT NULL)
  )
);
