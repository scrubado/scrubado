
-- ============================================================
-- SCRUBADO
-- Migration 010: Business Governance
-- ============================================================
--
-- System administration and business authorization are separate.
--
-- Jared:   SUPER_ADMIN + business signatory
-- Kristen: BUSINESS_ADMIN + business signatory
-- Michael: SUPER_ADMIN without business signatory authority
--
-- This migration does not provision administrator accounts.
-- ============================================================


-- ============================================================
-- BUSINESS SIGNATORIES
-- ============================================================

CREATE TABLE public.business_signatories (
    user_id UUID PRIMARY KEY
        REFERENCES public.users(id) ON DELETE RESTRICT,

    signatory_code VARCHAR(32) NOT NULL UNIQUE,

    is_active BOOLEAN NOT NULL DEFAULT FALSE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT business_signatories_code_check
        CHECK (signatory_code IN ('jared', 'kristen'))
);


-- ============================================================
-- BUSINESS APPROVAL REQUESTS
-- ============================================================

CREATE TABLE public.business_approval_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    action_type VARCHAR(64) NOT NULL,

    entity_type VARCHAR(64) NOT NULL,

    entity_id UUID NOT NULL,

    requested_by UUID NOT NULL
        REFERENCES public.users(id) ON DELETE RESTRICT,

    payload JSONB NOT NULL,

    payload_hash VARCHAR(64) NOT NULL,

    status VARCHAR(32) NOT NULL DEFAULT 'pending',

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    expires_at TIMESTAMPTZ NOT NULL,

    approved_at TIMESTAMPTZ,

    executed_at TIMESTAMPTZ,

    CONSTRAINT business_approval_action_check
        CHECK (
            action_type IN (
                'cleaner_verification',
                'cleaner_suspension',
                'booking_approval',
                'booking_assignment',
                'booking_substitution',
                'payment_approval',
                'refund_approval',
                'refund_reconciliation',
                'payout_approval',
                'banking_change',
                'pricing_change',
                'membership_change',
                'business_policy_change'
            )
        ),

    CONSTRAINT business_approval_status_check
        CHECK (
            status IN (
                'pending',
                'approved',
                'rejected',
                'expired',
                'cancelled',
                'executed',
                'failed'
            )
        ),

    CONSTRAINT business_approval_payload_check
        CHECK (jsonb_typeof(payload) = 'object'),

    CONSTRAINT business_approval_hash_check
        CHECK (payload_hash ~ '^[0-9a-f]{64}$'),

    CONSTRAINT business_approval_expiration_check
        CHECK (expires_at > created_at),

    CONSTRAINT business_approval_execution_check
        CHECK (
            (status <> 'executed' AND executed_at IS NULL)
            OR
            (
                status = 'executed'
                AND executed_at IS NOT NULL
                AND approved_at IS NOT NULL
                AND executed_at >= approved_at
            )
        ),

    CONSTRAINT business_approval_approved_check
        CHECK (
            status NOT IN ('approved', 'executed', 'failed')
            OR approved_at IS NOT NULL
        ),

    CONSTRAINT business_approval_request_hash_unique
        UNIQUE (id, payload_hash)
);


-- ============================================================
-- BUSINESS APPROVAL VOTES
-- ============================================================

CREATE TABLE public.business_approval_votes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    request_id UUID NOT NULL,

    signatory_user_id UUID NOT NULL
        REFERENCES public.business_signatories(user_id)
        ON DELETE RESTRICT,

    decision VARCHAR(16) NOT NULL,

    payload_hash VARCHAR(64) NOT NULL,

    decision_note TEXT,

    decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT business_approval_vote_request_fk
        FOREIGN KEY (request_id, payload_hash)
        REFERENCES public.business_approval_requests(
            id,
            payload_hash
        )
        ON DELETE RESTRICT,

    CONSTRAINT business_approval_vote_decision_check
        CHECK (decision IN ('approve', 'reject')),

    CONSTRAINT business_approval_vote_hash_check
        CHECK (payload_hash ~ '^[0-9a-f]{64}$'),

    CONSTRAINT business_approval_vote_note_check
        CHECK (
            decision_note IS NULL
            OR char_length(decision_note) <= 2000
        ),

    CONSTRAINT business_approval_vote_unique
        UNIQUE (request_id, signatory_user_id)
);


-- ============================================================
-- INDEXES
-- ============================================================

CREATE INDEX business_approval_requests_status_idx
    ON public.business_approval_requests(status);

CREATE INDEX business_approval_requests_entity_idx
    ON public.business_approval_requests(entity_type, entity_id);

CREATE INDEX business_approval_requests_expiration_idx
    ON public.business_approval_requests(expires_at)
    WHERE status IN ('pending', 'approved');

CREATE INDEX business_approval_requests_requester_idx
    ON public.business_approval_requests(requested_by);

CREATE INDEX business_approval_votes_signatory_idx
    ON public.business_approval_votes(signatory_user_id);

CREATE UNIQUE INDEX business_approval_one_open_action_idx
    ON public.business_approval_requests(
        action_type,
        entity_type,
        entity_id
    )
    WHERE status IN ('pending', 'approved');


-- ============================================================
-- SIGNATORY IDENTITY PROTECTION
-- ============================================================

CREATE FUNCTION public.guard_business_signatory()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    account_role TEXT;
    account_status TEXT;
    account_email TEXT;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION
            'Business signatory records cannot be deleted';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NEW.user_id IS DISTINCT FROM OLD.user_id
            OR NEW.signatory_code IS DISTINCT FROM OLD.signatory_code
            OR NEW.created_at IS DISTINCT FROM OLD.created_at
        THEN
            RAISE EXCEPTION
                'Business signatory identity cannot be modified';
        END IF;
    END IF;

    SELECT
        role,
        status,
        lower(email)
    INTO
        account_role,
        account_status,
        account_email
    FROM public.users
    WHERE id = NEW.user_id
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Signatory account does not exist';
    END IF;

    IF NEW.signatory_code = 'jared' THEN
        IF account_role IS DISTINCT FROM 'super_admin'
            OR account_email IS DISTINCT FROM 'jared@scrubado.com'
        THEN
            RAISE EXCEPTION
                'Jared requires the designated SUPER_ADMIN account';
        END IF;

    ELSIF NEW.signatory_code = 'kristen' THEN
        IF account_role IS DISTINCT FROM 'business_admin'
            OR account_email IS DISTINCT FROM 'kristen@scrubado.com'
        THEN
            RAISE EXCEPTION
                'Kristen requires the designated BUSINESS_ADMIN account';
        END IF;

    ELSE
        RAISE EXCEPTION 'Unrecognized business signatory';
    END IF;

    IF NEW.is_active
        AND account_status IS DISTINCT FROM 'active'
    THEN
        RAISE EXCEPTION
            'Inactive user cannot be an active business signatory';
    END IF;

    IF TG_OP = 'INSERT' THEN
        NEW.created_at := clock_timestamp();
    END IF;

    NEW.updated_at := clock_timestamp();

    RETURN NEW;
END;
$$;

CREATE TRIGGER business_signatory_guard
BEFORE INSERT OR UPDATE OR DELETE
ON public.business_signatories
FOR EACH ROW
EXECUTE FUNCTION public.guard_business_signatory();


-- ============================================================
-- APPROVAL REQUEST CREATION AND IMMUTABILITY
-- ============================================================

CREATE FUNCTION public.guard_business_approval_request()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    valid_approvals INTEGER;
    valid_rejections INTEGER;
    checked_at TIMESTAMPTZ;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION
            'Business approval history cannot be deleted';
    END IF;

    IF TG_OP = 'INSERT' THEN

        IF NEW.status IS DISTINCT FROM 'pending'
            OR NEW.approved_at IS NOT NULL
            OR NEW.executed_at IS NOT NULL
        THEN
            RAISE EXCEPTION
                'New approval requests must begin in pending status';
        END IF;

        PERFORM 1
        FROM public.users
        WHERE id = NEW.requested_by
            AND status = 'active'
            AND role IN ('super_admin', 'business_admin')
        FOR SHARE;

        IF NOT FOUND THEN
            RAISE EXCEPTION
                'Active administrator account required';
        END IF;

        NEW.created_at := clock_timestamp();
        NEW.updated_at := NEW.created_at;

        IF NEW.expires_at <= NEW.created_at THEN
            RAISE EXCEPTION
                'Approval expiration must be in the future';
        END IF;

        -- PostgreSQL-generated SHA-256 digest.
        -- Bind the payload to its action and target entity.

        NEW.payload_hash := encode(
            sha256(
                convert_to(
                    jsonb_build_object(
                        'action_type', NEW.action_type,
                        'entity_type', NEW.entity_type,
                        'entity_id', NEW.entity_id,
                        'payload', NEW.payload
                    )::TEXT,
                    'UTF8'
                )
            ),
            'hex'
        );

        RETURN NEW;
    END IF;

    -- Immutable request identity and authorization details.

    IF NEW.id IS DISTINCT FROM OLD.id
        OR NEW.action_type IS DISTINCT FROM OLD.action_type
        OR NEW.entity_type IS DISTINCT FROM OLD.entity_type
        OR NEW.entity_id IS DISTINCT FROM OLD.entity_id
        OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
        OR NEW.payload IS DISTINCT FROM OLD.payload
        OR NEW.payload_hash IS DISTINCT FROM OLD.payload_hash
        OR NEW.created_at IS DISTINCT FROM OLD.created_at
        OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
    THEN
        RAISE EXCEPTION
            'Approval request identity and payload are immutable';
    END IF;

    -- Approval timestamps are controlled by the trigger.

    IF NEW.approved_at IS DISTINCT FROM OLD.approved_at
        OR NEW.executed_at IS DISTINCT FROM OLD.executed_at
    THEN
        RAISE EXCEPTION
            'Approval timestamps cannot be assigned manually';
    END IF;

    IF OLD.status IN (
        'executed',
        'rejected',
        'expired',
        'cancelled',
        'failed'
    ) THEN
        RAISE EXCEPTION
            'Finalized approval requests cannot be modified';
    END IF;

    IF NEW.status = OLD.status THEN
        RAISE EXCEPTION
            'Approval update must change status';
    END IF;

    IF OLD.status = 'pending'
        AND NEW.status NOT IN (
            'approved',
            'rejected',
            'expired',
            'cancelled'
        )
    THEN
        RAISE EXCEPTION
            'Invalid transition from pending status';
    END IF;

    IF OLD.status = 'approved'
        AND NEW.status NOT IN (
            'executed',
            'expired',
            'cancelled',
            'failed'
        )
    THEN
        RAISE EXCEPTION
            'Invalid transition from approved status';
    END IF;

    -- Recheck and lock current signatory identities before
    -- accepting approval, rejection or execution.

    IF NEW.status IN ('approved', 'rejected', 'executed') THEN

        PERFORM s.user_id
        FROM public.business_signatories s
        JOIN public.users u
            ON u.id = s.user_id
        WHERE s.is_active = TRUE
            AND u.status = 'active'
            AND (
                (
                    s.signatory_code = 'jared'
                    AND u.role = 'super_admin'
                    AND lower(u.email) = 'jared@scrubado.com'
                )
                OR
                (
                    s.signatory_code = 'kristen'
                    AND u.role = 'business_admin'
                    AND lower(u.email) = 'kristen@scrubado.com'
                )
            )
        ORDER BY s.signatory_code
        FOR SHARE OF s, u;

        SELECT
            COUNT(DISTINCT s.signatory_code)
                FILTER (WHERE v.decision = 'approve'),

            COUNT(DISTINCT s.signatory_code)
                FILTER (WHERE v.decision = 'reject')

        INTO valid_approvals, valid_rejections

        FROM public.business_approval_votes v
        JOIN public.business_signatories s
            ON s.user_id = v.signatory_user_id
        JOIN public.users u
            ON u.id = s.user_id

        WHERE v.request_id = OLD.id
            AND v.payload_hash = OLD.payload_hash
            AND s.is_active = TRUE
            AND u.status = 'active'
            AND (
                (
                    s.signatory_code = 'jared'
                    AND u.role = 'super_admin'
                    AND lower(u.email) = 'jared@scrubado.com'
                )
                OR
                (
                    s.signatory_code = 'kristen'
                    AND u.role = 'business_admin'
                    AND lower(u.email) = 'kristen@scrubado.com'
                )
            );

        checked_at := clock_timestamp();

        IF NEW.status IN ('approved', 'executed') THEN

            IF OLD.expires_at <= checked_at THEN
                RAISE EXCEPTION 'Approval request has expired';
            END IF;

            IF valid_approvals <> 2
                OR valid_rejections <> 0
            THEN
                RAISE EXCEPTION
                    'Jared and Kristen must both approve this request';
            END IF;

            IF NEW.status = 'approved' THEN
                NEW.approved_at := checked_at;
            END IF;

            IF NEW.status = 'executed' THEN
                NEW.executed_at := checked_at;
            END IF;

        ELSIF NEW.status = 'rejected' THEN

            IF valid_rejections < 1 THEN
                RAISE EXCEPTION
                    'A valid signatory rejection is required';
            END IF;

        END IF;

    END IF;

    IF NEW.status = 'expired'
        AND OLD.expires_at > clock_timestamp()
    THEN
        RAISE EXCEPTION
            'Approval request has not yet expired';
    END IF;

    NEW.updated_at := clock_timestamp();

    RETURN NEW;
END;
$$;

CREATE TRIGGER business_approval_request_guard
BEFORE INSERT OR UPDATE OR DELETE
ON public.business_approval_requests
FOR EACH ROW
EXECUTE FUNCTION public.guard_business_approval_request();


-- ============================================================
-- VOTE VALIDATION AND IMMUTABILITY
-- ============================================================

CREATE FUNCTION public.guard_business_approval_vote()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    approval_request RECORD;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION
            'Recorded business approval votes are immutable';
    END IF;

    -- Lock the request to serialize competing votes
    -- and approval status transitions.

    SELECT
        id,
        status,
        payload_hash,
        expires_at
    INTO approval_request
    FROM public.business_approval_requests
    WHERE id = NEW.request_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Approval request does not exist';
    END IF;

    IF approval_request.status <> 'pending' THEN
        RAISE EXCEPTION
            'Only pending requests accept new votes';
    END IF;

    IF approval_request.payload_hash
        IS DISTINCT FROM NEW.payload_hash
    THEN
        RAISE EXCEPTION 'Approval payload hash mismatch';
    END IF;

    PERFORM 1
    FROM public.business_signatories s
    JOIN public.users u
        ON u.id = s.user_id
    WHERE s.user_id = NEW.signatory_user_id
        AND s.is_active = TRUE
        AND u.status = 'active'
        AND (
            (
                s.signatory_code = 'jared'
                AND u.role = 'super_admin'
                AND lower(u.email) = 'jared@scrubado.com'
            )
            OR
            (
                s.signatory_code = 'kristen'
                AND u.role = 'business_admin'
                AND lower(u.email) = 'kristen@scrubado.com'
            )
        )
    FOR SHARE OF s, u;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Active authorized business signatory required';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.business_approval_votes
        WHERE request_id = NEW.request_id
            AND decision = 'reject'
    ) THEN
        RAISE EXCEPTION
            'A signatory has already rejected this request';
    END IF;

    NEW.decided_at := clock_timestamp();

    IF approval_request.expires_at <= NEW.decided_at THEN
        RAISE EXCEPTION 'Approval request has expired';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER business_approval_vote_guard
BEFORE INSERT OR UPDATE OR DELETE
ON public.business_approval_votes
FOR EACH ROW
EXECUTE FUNCTION public.guard_business_approval_vote();


-- ============================================================
-- PROTECT GOVERNANCE HISTORY AGAINST TRUNCATE
-- ============================================================

CREATE FUNCTION public.prevent_governance_truncate()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    RAISE EXCEPTION
        'Governance tables cannot be truncated';
END;
$$;

CREATE TRIGGER business_signatory_no_truncate
BEFORE TRUNCATE
ON public.business_signatories
FOR EACH STATEMENT
EXECUTE FUNCTION public.prevent_governance_truncate();

CREATE TRIGGER business_request_no_truncate
BEFORE TRUNCATE
ON public.business_approval_requests
FOR EACH STATEMENT
EXECUTE FUNCTION public.prevent_governance_truncate();

CREATE TRIGGER business_vote_no_truncate
BEFORE TRUNCATE
ON public.business_approval_votes
FOR EACH STATEMENT
EXECUTE FUNCTION public.prevent_governance_truncate();


-- ============================================================
-- DOCUMENTATION
-- ============================================================

COMMENT ON TABLE public.business_signatories IS
    'Business signatory authority independent of administrator roles.';

COMMENT ON TABLE public.business_approval_requests IS
    'Immutable business decisions requiring dual authorization.';

COMMENT ON TABLE public.business_approval_votes IS
    'Immutable individual decisions bound to an approval payload hash.';

COMMENT ON COLUMN public.business_approval_requests.payload_hash IS
    'Database-generated SHA-256 digest of action, entity and JSONB payload.';

COMMENT ON COLUMN public.business_signatories.is_active IS
    'Signatory must be explicitly activated after secure account enrollment.';


-- ============================================================
-- END MIGRATION
-- ============================================================
--
-- No administrator accounts created.
-- No administrator accounts promoted.
-- No signatories automatically activated.
-- No payments or bookings modified.
-- No production deployment authorized.
--
-- Application authentication, independent MFA, execution
-- transactions and audit integration remain mandatory.
