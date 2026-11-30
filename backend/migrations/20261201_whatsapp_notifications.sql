-- WhatsApp notification channel (shipped OFF; see PR description to enable).
-- Applied in production by the boot patch in src/main.ts; this file is the
-- record and the path for a fresh database. Every statement is idempotent.

-- Per-client enablement. No row = off.
CREATE TABLE IF NOT EXISTS whatsapp_client_settings (
  client_id  uuid PRIMARY KEY,
  enabled    boolean NOT NULL DEFAULT false,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Per-user consent. No row = role default (ESS employees off, staff on).
CREATE TABLE IF NOT EXISTS whatsapp_user_preferences (
  user_id    uuid PRIMARY KEY,
  opted_in   boolean NOT NULL,
  source     varchar(20) NOT NULL DEFAULT 'APP',
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- STOP replies, kept by number so an opt-out holds even for a number no user
-- record matches yet.
CREATE TABLE IF NOT EXISTS whatsapp_phone_opt_outs (
  phone_e164   varchar(16) PRIMARY KEY,
  opted_out_at timestamptz NOT NULL DEFAULT now()
);

-- One row per send attempt. Only the last four digits of the number are kept.
CREATE TABLE IF NOT EXISTS whatsapp_delivery_log (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  alert_type          varchar(40) NOT NULL,
  template_name       varchar(120) NOT NULL,
  user_id             uuid,
  client_id           uuid,
  phone_last4         varchar(4),
  delivery_key        varchar(64),
  status              varchar(20) NOT NULL,
  provider_message_id varchar(160),
  error               text
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_delivery_log_created
  ON whatsapp_delivery_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_whatsapp_delivery_log_provider_id
  ON whatsapp_delivery_log (provider_message_id) WHERE provider_message_id IS NOT NULL;

-- Shared de-duplication receipts (normally created by 20260912_automation_delivery_dedup.sql).
CREATE TABLE IF NOT EXISTS automation_delivery_receipts (
  delivery_key text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);
