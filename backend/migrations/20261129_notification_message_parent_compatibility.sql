-- Current notifications and legacy threads share this message table.
-- Preserve both foreign keys and all historical rows. Do not copy thread IDs
-- into notification_id: they refer to different parent tables.
DO $$
BEGIN
  -- Fail the migration rather than wait indefinitely behind live message writes.
  PERFORM set_config('lock_timeout', '5s', true);
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'notification_messages'
      AND column_name = 'thread_id'
  ) THEN
    ALTER TABLE notification_messages ALTER COLUMN thread_id DROP NOT NULL;
    -- NOT VALID avoids scanning/changing historical rows during deployment,
    -- while enforcing a parent on every new or updated message.
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'notification_messages'::regclass
        AND conname = 'notification_message_has_parent'
    ) THEN
      ALTER TABLE notification_messages
        ADD CONSTRAINT notification_message_has_parent
        CHECK (thread_id IS NOT NULL OR notification_id IS NOT NULL) NOT VALID;
    END IF;
  END IF;
END $$;
