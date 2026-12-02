-- Action execution remains disabled until domain adapters and confirmation UI ship.
CREATE TABLE IF NOT EXISTS assistant_action_proposals (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  session_hash varchar(64) NOT NULL,
  action varchar(120) NOT NULL,
  input jsonb NOT NULL,
  preview jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  state varchar(20) NOT NULL CHECK (state IN ('PREPARED','COMPLETED','CANCELLED')),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((state = 'COMPLETED') = (result IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_assistant_actions_user_created
  ON assistant_action_proposals (user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS assistant_action_events (
  id bigserial PRIMARY KEY,
  proposal_id uuid NOT NULL REFERENCES assistant_action_proposals(id),
  user_id uuid NOT NULL REFERENCES users(id),
  event varchar(20) NOT NULL CHECK (event IN ('CONFIRMED','CANCELLED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (proposal_id, event)
);

-- Explicit, enumerated presentation preferences only; no financial or permission rules.
CREATE TABLE IF NOT EXISTS assistant_user_preferences (
  user_id uuid NOT NULL REFERENCES users(id),
  client_scope uuid NOT NULL,
  preference_key varchar(30) NOT NULL CHECK (preference_key IN ('language','detail','presentation')),
  preference_value varchar(30) NOT NULL,
  source varchar(30) NOT NULL DEFAULT 'USER_CONFIRMATION' CHECK (source = 'USER_CONFIRMATION'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id, client_scope, preference_key),
  CHECK ((preference_key='language' AND preference_value IN ('English','Telugu','Hindi'))
      OR (preference_key='detail' AND preference_value IN ('Brief','Detailed'))
      OR (preference_key='presentation' AND preference_value IN ('Paragraphs','Bullets')))
);
