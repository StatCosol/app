-- Link an audit finding to the checklist point it was raised from.
-- Nullable and unconstrained: findings typed freely have no point, and a point
-- removed from a checklist must not take its finding with it.
-- Also applied at boot (src/main.ts), so this file is the record of the change.
ALTER TABLE audit_observations
  ADD COLUMN IF NOT EXISTS checklist_item_id uuid;
