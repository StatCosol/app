import { createHash } from 'crypto';

/** Keep the dashboard and the checklist on the same stored draft format. */
export function documentSourceToken(doc?: { id: string } | null): string {
  return doc ? `doc:${doc.id}` : '';
}

export function evidenceSourceToken(
  evidence?: {
    uploaded_at: string | Date;
    artifact_brief?: string | null;
  } | null,
): string {
  if (!evidence) return '';
  const brief = createHash('sha1')
    .update(String(evidence.artifact_brief || ''))
    .digest('hex')
    .slice(0, 12);
  return `ev:${new Date(evidence.uploaded_at).getTime()}:${brief}`;
}

/** The worker refreshes queued points while they wait for their turn. */
export function interruptedDraft(row: {
  state: string;
  updated_at: string | Date;
}): boolean {
  return (
    row.state === 'QUEUED' &&
    Date.now() - new Date(row.updated_at).getTime() > 10 * 60 * 1000
  );
}
