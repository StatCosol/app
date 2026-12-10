import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

type Db = { query(sql: string, params?: any[]): Promise<any> };

/** Share of published reports sampled at random, in percent. */
export const QA_RANDOM_PERCENT = 15;
/** Every report whose audit raised at least this many non-compliances is sampled. */
export const QA_NC_THRESHOLD = 3;
/** An auditor's first reports are always sampled. */
export const QA_NEW_AUDITOR_REPORTS = 5;
/** How far back the queue looks, in days. */
export const QA_WINDOW_DAYS = 120;

export const QA_VERDICTS = [
  'BENCHMARK',
  'COACHING_NOTE',
  'RECALL_REQUESTED',
] as const;
export type QaVerdict = (typeof QA_VERDICTS)[number];

export interface QaReviewInput {
  citationAccuracy: number;
  evidenceClarity: number;
  briefProfessionalism: number;
  aiOverrideAccuracy?: number | null;
  verdict: QaVerdict;
  note?: string;
}

/**
 * Published reports of the given clients, each with the reason it is in the
 * CCO's sample and the review already recorded for it, if any. A report is
 * sampled when its audit has a high or critical observation, raised several
 * non-compliances, is among its auditor's first reports, or falls in the
 * random share. The random share is taken from the report id, so the same
 * report is in or out every time the queue is read.
 */
export function reportQaQueue(db: Db, clientIds: string[]) {
  if (!clientIds.length) return Promise.resolve([]);
  return db.query(
    `WITH published AS (
       SELECT r.id AS report_id, r.audit_id, COALESCE(r.version_no, 1) AS version_no,
              r.published_date, r.blended_score,
              a.audit_code, a.audit_type, a.period_code, a.client_id, a.branch_id,
              a.assigned_auditor_id, a.contractor_user_id,
              row_number() OVER (
                PARTITION BY a.assigned_auditor_id
                ORDER BY r.published_date, r.created_at, r.id
              ) AS auditor_report_no
         FROM audit_reports r
         JOIN audits a ON a.id = r.audit_id
        WHERE r.status = 'PUBLISHED'
     ), scored AS (
       SELECT p.*,
              (SELECT count(*)::int FROM audit_non_compliances nc WHERE nc.audit_id = p.audit_id) AS nc_count,
              EXISTS (SELECT 1 FROM audit_observations o WHERE o.audit_id = p.audit_id AND upper(o.risk) IN ('HIGH','CRITICAL')) AS high_risk,
              (abs(hashtext(p.report_id::text)) % 100) < $2 AS random_pick
         FROM published p
        WHERE p.client_id = ANY($1::uuid[])
          AND p.published_date >= (CURRENT_DATE - $5::int)
     )
     SELECT s.report_id AS "reportId", s.audit_id AS "auditId", s.version_no AS "versionNo",
            s.published_date AS "publishedDate", s.blended_score AS "score",
            s.audit_code AS "auditCode", s.audit_type AS "auditType", s.period_code AS "periodCode",
            s.client_id AS "clientId", c.client_name AS "clientName", b.branchname AS "branchName",
            au.name AS "auditorName", v.name AS "contractorName",
            s.nc_count AS "ncCount", s.high_risk AS "highRisk",
            CASE WHEN s.high_risk THEN 'HIGH_RISK'
                 WHEN s.nc_count >= $3 THEN 'MANY_NCS'
                 WHEN s.auditor_report_no <= $4 THEN 'NEW_AUDITOR'
                 ELSE 'RANDOM' END AS "sampleReason",
            q.id AS "reviewId", q.verdict, q.note, q.reviewed_at AS "reviewedAt",
            q.citation_accuracy AS "citationAccuracy", q.evidence_clarity AS "evidenceClarity",
            q.brief_professionalism AS "briefProfessionalism", q.ai_override_accuracy AS "aiOverrideAccuracy",
            rv.name AS "reviewedByName"
       FROM scored s
       LEFT JOIN clients c ON c.id = s.client_id
       LEFT JOIN client_branches b ON b.id = s.branch_id
       LEFT JOIN users au ON au.id = s.assigned_auditor_id
       LEFT JOIN users v ON v.id = s.contractor_user_id
       LEFT JOIN audit_report_qa_reviews q ON q.report_id = s.report_id AND q.version_no = s.version_no
       LEFT JOIN users rv ON rv.id = q.reviewed_by
      WHERE s.high_risk OR s.nc_count >= $3 OR s.auditor_report_no <= $4 OR s.random_pick OR q.id IS NOT NULL
      ORDER BY (q.id IS NULL) DESC, s.high_risk DESC, s.published_date DESC, s.report_id
      LIMIT 500`,
    [
      clientIds,
      QA_RANDOM_PERCENT,
      QA_NC_THRESHOLD,
      QA_NEW_AUDITOR_REPORTS,
      QA_WINDOW_DAYS,
    ],
  );
}

const rating = (value: unknown, label: string): number => {
  if (
    !Number.isInteger(value) ||
    (value as number) < 1 ||
    (value as number) > 5
  )
    throw new BadRequestException(`Rate ${label} from 1 to 5`);
  return value as number;
};

/** Validate and store a CCO's review of one published report. */
export async function recordReportQa(
  db: Db,
  reviewer: { userId: string; roleCode: string },
  reportId: string,
  input: QaReviewInput,
  allowedClientIds: string[],
) {
  if (reviewer.roleCode !== 'CCO')
    throw new ForbiddenException('Only a CCO can record a report review');
  const citation = rating(
    input?.citationAccuracy,
    'statutory citation accuracy',
  );
  const evidence = rating(input?.evidenceClarity, 'evidence clarity');
  const brief = rating(
    input?.briefProfessionalism,
    'how the findings are written',
  );
  const aiOverride =
    input.aiOverrideAccuracy == null
      ? null
      : rating(input.aiOverrideAccuracy, 'AI override accuracy');
  if (!QA_VERDICTS.includes(input.verdict))
    throw new BadRequestException('Choose a verdict');
  const note = typeof input.note === 'string' ? input.note.trim() : '';
  if (note.length > 4000)
    throw new BadRequestException('The note must be at most 4000 characters');
  if (input.verdict !== 'BENCHMARK' && note.length < 10)
    throw new BadRequestException(
      'Explain what to improve or why the report should be recalled (at least 10 characters)',
    );
  const [report] = await db.query(
    `SELECT r.id, r.audit_id, r.status, COALESCE(r.version_no, 1) AS version_no,
            a.client_id, a.branch_id, a.audit_code, a.assigned_auditor_id,
            c.assigned_crm_id
       FROM audit_reports r
       JOIN audits a ON a.id = r.audit_id
       LEFT JOIN clients c ON c.id = a.client_id
      WHERE r.id = $1`,
    [reportId],
  );
  if (!report) throw new NotFoundException('Report not found');
  if (!allowedClientIds.includes(report.client_id))
    throw new ForbiddenException('Client not in CCO scope');
  if (report.status !== 'PUBLISHED')
    throw new BadRequestException('Only a published report can be reviewed');
  const queue = await reportQaQueue(db, [report.client_id]);
  const queued = queue.find((row: any) => row.reportId === report.id);
  const inserted = await db.query(
    `INSERT INTO audit_report_qa_reviews(report_id,audit_id,client_id,version_no,citation_accuracy,evidence_clarity,brief_professionalism,ai_override_accuracy,verdict,note,sample_reason,reviewed_by)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (report_id, version_no) DO NOTHING
     RETURNING id`,
    [
      report.id,
      report.audit_id,
      report.client_id,
      report.version_no,
      citation,
      evidence,
      brief,
      aiOverride,
      input.verdict,
      note,
      queued?.sampleReason || 'RANDOM',
      reviewer.userId,
    ],
  );
  if (!inserted.length)
    throw new ConflictException(
      'This report revision has already been reviewed',
    );
  return {
    id: inserted[0].id as string,
    verdict: input.verdict,
    note,
    scores: { citation, evidence, brief, aiOverride },
    report: {
      id: report.id as string,
      auditId: report.audit_id as string,
      auditCode: (report.audit_code as string) || null,
      clientId: report.client_id as string,
      branchId: (report.branch_id as string) || null,
      auditorId: (report.assigned_auditor_id as string) || null,
      crmId: (report.assigned_crm_id as string) || null,
    },
  };
}

/** The notice sent to the auditor and the CRM, in words that need no key. */
export function qaNotice(result: Awaited<ReturnType<typeof recordReportQa>>) {
  const ref = result.report.auditCode
    ? `audit ${result.report.auditCode}`
    : 'an audit';
  const heading =
    result.verdict === 'BENCHMARK'
      ? `Report for ${ref} marked as a benchmark`
      : result.verdict === 'COACHING_NOTE'
        ? `Coaching note on the report for ${ref}`
        : `Recall requested for the report for ${ref}`;
  const s = result.scores;
  const lines = [
    result.verdict === 'BENCHMARK'
      ? 'The CCO reviewed this published report and marked it as a good example.'
      : result.verdict === 'COACHING_NOTE'
        ? 'The CCO reviewed this published report and left a note. The report stays published.'
        : 'The CCO reviewed this published report and asks for it to be recalled and corrected. CRM: recall the report from the audit, then return it to the auditor.',
    `Scores (1 to 5): statutory citations ${s.citation}, evidence clarity ${s.evidence}, wording of findings ${s.brief}` +
      (s.aiOverride == null ? '.' : `, AI overrides ${s.aiOverride}.`),
    result.note ? `Note: ${result.note}` : '',
  ];
  return { subject: heading, message: lines.filter(Boolean).join('\n\n') };
}

/** What the CCO reads to judge a published report: its text, findings and non-compliances. */
export async function reportQaDetail(
  db: Db,
  reportId: string,
  allowedClientIds: string[],
) {
  const [row] = await db.query(
    `SELECT r.id AS "reportId", r.audit_id AS "auditId", r.status,
            COALESCE(r.version_no, 1) AS "versionNo", r.report_number AS "reportNumber",
            r.executive_summary AS "executiveSummary", r.scope, r.methodology,
            r.findings, r.recommendations, r.published_date AS "publishedDate",
            r.doc_score AS "docScore", r.obs_score AS "obsScore", r.blended_score AS "score",
            r.selected_observation_ids AS "selectedObservationIds",
            a.client_id AS "clientId", a.audit_code AS "auditCode"
       FROM audit_reports r
       JOIN audits a ON a.id = r.audit_id
      WHERE r.id = $1`,
    [reportId],
  );
  if (!row) throw new NotFoundException('Report not found');
  if (!allowedClientIds.includes(row.clientId))
    throw new ForbiddenException('Client not in CCO scope');
  // The published report prints only the observations the auditor selected
  // (all of them when none were picked). The CCO judges that same list, so
  // the rule here is the one issued-report.ts renders with.
  const { selectedObservationIds, ...report } = row;
  const selected = Array.isArray(selectedObservationIds)
    ? selectedObservationIds
    : [];
  const [observations, nonCompliances] = await Promise.all([
    db.query(
      `SELECT o.sequence_number AS "sequenceNumber", o.observation, o.risk, o.clause,
              o.consequences, o.compliance_requirements AS "complianceRequirements",
              o.elaboration, o.recommendation, o.status
         FROM audit_observations o
        WHERE o.audit_id = $1
          AND ($2::uuid[] = '{}'::uuid[] OR o.id = ANY($2::uuid[]))
        ORDER BY o.sequence_number NULLS LAST, o.created_at`,
      [report.auditId, selected],
    ),
    db.query(
      `SELECT nc.document_name AS "documentName", nc.remark, nc.status,
              nc.is_recurring AS "isRecurring", nc.raised_at AS "raisedAt"
         FROM audit_non_compliances nc
        WHERE nc.audit_id = $1
        ORDER BY nc.raised_at, nc.id`,
      [report.auditId],
    ),
  ]);
  return { ...report, observations, nonCompliances };
}
