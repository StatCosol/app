import { ENTRY_CATEGORIES } from './statutory-audit-entry.catalogue';
import { BadRequestException } from '@nestjs/common';
type Db = { query(sql: string, params?: any[]): Promise<any> };
/** Use audit-point decisions once fieldwork is in use; do not double-count uploads. */
export async function fieldworkScore(db: Db, auditId: string) {
  const [r] = await db.query(
    `SELECT COUNT(*) FILTER(WHERE status IN ('COMPLIED','NON_COMPLIED'))::int AS total, COUNT(*) FILTER(WHERE status='COMPLIED')::int AS complied, COUNT(*) FILTER(WHERE status='NON_COMPLIED')::int AS "nonComplied", COUNT(*) FILTER(WHERE status IN ('COMPLIED','NON_COMPLIED','NOT_APPLICABLE'))::int AS decided, (EXISTS(SELECT 1 FROM audit_item_reviews WHERE audit_id=$1) OR EXISTS(SELECT 1 FROM audit_item_evidence WHERE audit_id=$1)) AS managed FROM audit_checklist_items WHERE audit_id=$1 AND (EXISTS(SELECT 1 FROM audit_item_reviews WHERE audit_id=$1) OR EXISTS(SELECT 1 FROM audit_item_evidence WHERE audit_id=$1))`,
    [auditId],
  );
  return r?.managed && Number(r.decided || 0) > 0
    ? { ...r, score: r.total ? Math.round((r.complied / r.total) * 100) : 100 }
    : null;
}
const IST = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const finite = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
/**
 * " [captured onsite 11 Dec 2026, 10:02 IST at 17.38504, 78.48667 (within 12 m)]"
 * The time and place are what the auditor's device reported.
 */
export function captureNote(row: any): string {
  if (!row) return '';
  const parts: string[] = [];
  const at = row.captured_at ? new Date(row.captured_at) : null;
  if (at && !Number.isNaN(at.getTime())) parts.push(`${IST.format(at)} IST`);
  const lat = finite(row.latitude);
  const lng = finite(row.longitude);
  if (lat !== null && lng !== null) {
    const accuracy = finite(row.accuracy_m);
    parts.push(
      `at ${lat.toFixed(5)}, ${lng.toFixed(5)}${accuracy === null ? '' : ` (within ${accuracy} m)`}`,
    );
  }
  return parts.length ? ` [captured onsite ${parts.join(' ')}]` : '';
}
export function voiceNoteLine(row: any): string | null {
  if (!row) return null;
  const seconds = finite(row.duration_s);
  return `Auditor's voice note recorded onsite${seconds ? ` (${seconds} s)` : ''}`;
}
/**
 * The auditor's site check-ins of a physical audit, one printed line each:
 * "11 Dec 2026, 09:30 IST - Vikram Auditor - at 17.38500, 78.48660 (within 20 m)".
 * The time is the server's; the position is what the auditor's device reported.
 */
export async function siteVisitLines(
  db: Db,
  auditId: string,
): Promise<string[]> {
  const rows: any[] =
    (await db.query(
      'SELECT c.checked_in_at, c.latitude, c.longitude, c.accuracy_m, u.name AS auditor_name FROM audit_entry_site_checkins c LEFT JOIN users u ON u.id=c.user_id WHERE c.audit_id=$1 ORDER BY c.checked_in_at',
      [auditId],
    )) || [];
  return rows.map((row) => {
    const at = row.checked_in_at ? new Date(row.checked_in_at) : null;
    const lat = finite(row.latitude);
    const lng = finite(row.longitude);
    const accuracy = finite(row.accuracy_m);
    return [
      at && !Number.isNaN(at.getTime()) ? `${IST.format(at)} IST` : null,
      row.auditor_name || null,
      lat !== null && lng !== null
        ? `at ${lat.toFixed(5)}, ${lng.toFixed(5)}${accuracy === null ? '' : ` (within ${accuracy} m)`}`
        : null,
    ]
      .filter(Boolean)
      .join(' - ');
  });
}
export async function fieldworkAppendix(
  db: Db,
  auditId: string,
): Promise<
  Array<{ label: string; status: string; remarks: string; evidence: string }>
> {
  const fieldwork = await db.query(
    `SELECT i.item_label AS label,i.status,COALESCE(i.remarks,'') AS remarks,COALESCE((SELECT string_agg(e.file_name || ' [' || e.uploaded_role || ', revision ' || e.revision || '] - ' || e.description || CASE WHEN e.location IS NOT NULL THEN ' | Location: ' || e.location ELSE '' END, E'\n' ORDER BY e.created_at, e.id) FROM audit_item_evidence e WHERE e.item_id=i.id),'No files attached') AS evidence FROM audit_checklist_items i WHERE i.audit_id=$1 AND NOT (i.status='PENDING' AND EXISTS(SELECT 1 FROM audit_entry_sessions s WHERE s.audit_id=i.audit_id) AND NOT EXISTS(SELECT 1 FROM audit_item_evidence e WHERE e.item_id=i.id)) ORDER BY i.sort_order,i.created_at,i.id`,
    [auditId],
  );
  const statutory = await db.query(
    `SELECT a.item_id,a.answer,a.status,a.remarks,e.filename AS evidence,d.filename AS document,d.revision,d.review_status FROM audit_entry_answers a LEFT JOIN audit_entry_evidence e ON e.audit_id=a.audit_id AND e.item_id=a.item_id LEFT JOIN LATERAL (SELECT filename,revision,review_status FROM audit_entry_documents WHERE audit_id=a.audit_id AND item_id=a.item_id ORDER BY revision DESC LIMIT 1) d ON true WHERE a.audit_id=$1 ORDER BY a.item_id`,
    [auditId],
  );
  // Field facts of a physical audit, read apart from the answers so the
  // statement above stays as it was.
  const captures: any[] = statutory.some((row: any) => row.evidence)
    ? await db.query(
        'SELECT item_id, captured_at, latitude, longitude, accuracy_m FROM audit_entry_evidence WHERE audit_id=$1 AND (captured_at IS NOT NULL OR latitude IS NOT NULL)',
        [auditId],
      )
    : [];
  const voiceNotes: any[] = statutory.length
    ? await db.query(
        'SELECT item_id, duration_s FROM audit_entry_voice_notes WHERE audit_id=$1',
        [auditId],
      )
    : [];
  const orderedPoints = ENTRY_CATEGORIES.flatMap((c) =>
    c.items.map((p) => ({ ...p, category: c.name })),
  );
  const points = new Map(
    orderedPoints.map((p, order) => [p.id, { ...p, order }] as const),
  );
  const sortedStatutory = [...statutory].sort((a, b) => {
    const oa = points.get(a.item_id)?.order ?? Number.MAX_SAFE_INTEGER;
    const ob = points.get(b.item_id)?.order ?? Number.MAX_SAFE_INTEGER;
    return oa - ob || String(a.item_id).localeCompare(String(b.item_id));
  });
  return [
    ...fieldwork,
    ...sortedStatutory.map((row) => {
      const point = points.get(row.item_id);
      return {
        label: point
          ? point.category + ' / ' + point.serial + ': ' + point.description
          : row.item_id,
        status: row.status,
        remarks: [row.answer, row.remarks].filter(Boolean).join(' — '),
        evidence:
          [
            row.evidence
              ? row.evidence +
                captureNote(
                  (captures || []).find((c) => c.item_id === row.item_id),
                )
              : null,
            voiceNoteLine(
              (voiceNotes || []).find((v) => v.item_id === row.item_id),
            ),
            row.document
              ? row.document +
                ' [Auditee, version ' +
                row.revision +
                ', ' +
                row.review_status +
                ']'
              : null,
          ]
            .filter(Boolean)
            .join('; ') || 'No files attached',
      };
    }),
  ];
}

/**
 * Whether the workspace checklist still stands between an audit and its
 * submission. Evidence attached to a point (UPLOADED) and generated remarks
 * always need the auditor. A point nobody touched (PENDING) blocks only when
 * that checklist is the audit's checklist: once a statutory checklist is in
 * use its points are the audit, and the same work is not asked for twice.
 */
export async function fieldworkBlocksSubmission(
  db: Db,
  auditId: string,
): Promise<boolean> {
  const rows = await db.query(
    `SELECT 1 FROM audit_checklist_items i WHERE i.audit_id=$1 AND (i.status='UPLOADED' OR (i.automated_remarks IS NOT NULL AND NOT i.automation_reviewed) OR (i.status='PENDING' AND NOT EXISTS(SELECT 1 FROM audit_entry_sessions s WHERE s.audit_id=i.audit_id))) LIMIT 1`,
    [auditId],
  );
  return rows.length > 0;
}

export async function assertFieldworkReviewed(db: Db, auditId: string) {
  // The database refuses a report whose statutory checklist is still open; say
  // so in words the auditor can act on.
  const open = await db.query(
    'SELECT 1 FROM audit_entry_sessions WHERE audit_id=$1 AND submitted_at IS NULL LIMIT 1',
    [auditId],
  );
  if (open.length)
    throw new BadRequestException(
      'Submit the audit checklist first: save every point in it and submit the audit, then send the report for review.',
    );
  if (await fieldworkBlocksSubmission(db, auditId))
    throw new BadRequestException(
      'Review all audit evidence before finalizing the report.',
    );
}
