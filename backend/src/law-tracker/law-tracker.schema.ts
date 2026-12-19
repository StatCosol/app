/**
 * Law-change tracker schema. Applied by the boot patch in main.ts and by
 * migrations/20261201_law_change_tracker.sql (keep the two identical).
 * Every statement is idempotent.
 */
export const LAW_TRACKER_SCHEMA_SQL: string[] = [
  `CREATE TABLE IF NOT EXISTS law_sources (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code varchar(60) NOT NULL UNIQUE,
    label varchar(200) NOT NULL,
    url text NOT NULL,
    kind varchar(12) NOT NULL DEFAULT 'LISTING' CHECK (kind IN ('LISTING','DOCUMENT')),
    category varchar(20) NOT NULL DEFAULT 'STATE',
    state_code varchar(8),
    is_active boolean NOT NULL DEFAULT true,
    etag text,
    last_modified text,
    baseline_done boolean NOT NULL DEFAULT false,
    last_checked_at timestamptz,
    last_status varchar(30),
    last_error text,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS law_allowed_hosts (
    host varchar(253) PRIMARY KEY,
    note text,
    added_by uuid,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS law_source_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    source_id uuid NOT NULL REFERENCES law_sources(id) ON DELETE CASCADE,
    item_key char(64) NOT NULL UNIQUE,
    url text NOT NULL,
    title text,
    status varchar(20) NOT NULL DEFAULT 'NEW' CHECK (status IN
      ('BASELINE','NEW','AWAITING_AI','IRRELEVANT','TRIAGED','NEEDS_READING','DUPLICATE','FAILED','SKIPPED_ROBOTS')),
    doc_hash char(64),
    duplicate_of uuid REFERENCES law_source_items(id) ON DELETE SET NULL,
    content_type varchar(120),
    byte_size integer,
    page_count integer,
    raw_content bytea,
    text_content text,
    ai_summary text,
    ai_model varchar(80),
    triage_error text,
    discovered_at timestamptz NOT NULL DEFAULT now(),
    fetched_at timestamptz,
    triaged_at timestamptz
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_law_items_doc_hash
     ON law_source_items(doc_hash) WHERE doc_hash IS NOT NULL AND status <> 'DUPLICATE'`,
  `CREATE INDEX IF NOT EXISTS idx_law_items_status ON law_source_items(status, discovered_at DESC)`,
  `CREATE TABLE IF NOT EXISTS law_change_proposals (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    item_id uuid NOT NULL REFERENCES law_source_items(id) ON DELETE CASCADE,
    change_type varchar(20) NOT NULL,
    status varchar(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN
      ('PENDING','NEEDS_READING','APPROVED','REJECTED')),
    state_codes text[] NOT NULL DEFAULT '{}',
    acts text[] NOT NULL DEFAULT '{}',
    effective_date date,
    confidence numeric(4,3) NOT NULL DEFAULT 0,
    title text NOT NULL,
    summary text,
    source_quote text,
    source_page integer,
    ai_payload jsonb,
    approved_payload jsonb,
    warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
    reviewed_by uuid,
    reviewed_at timestamptz,
    review_note text,
    applied_result jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_law_proposals_status ON law_change_proposals(status, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS law_content_change_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    proposal_id uuid NOT NULL UNIQUE REFERENCES law_change_proposals(id) ON DELETE CASCADE,
    target varchar(30) NOT NULL,
    change_type varchar(20) NOT NULL,
    state_codes text[] NOT NULL DEFAULT '{}',
    effective_date date,
    title text NOT NULL,
    description text NOT NULL,
    source_url text,
    status varchar(16) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_PROGRESS','DONE','DROPPED')),
    resolution_note text,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    closed_at timestamptz
  )`,
];
