import { createHash } from 'crypto';
import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ReqUser } from '../access/access-scope.service';
import { AiCoreService } from '../ai/ai-core.service';
import { AiFailureKind, aiFailureText } from '../ai/ai-failure';
import { maskIdentityNumbers } from '../common/identity-mask';
import { readDocumentContent } from '../ai/document-reading/document-content';
import { StatutoryAuditEntryService } from './statutory-audit-entry.service';
import { ENTRY_CATEGORIES } from './statutory-audit-entry.catalogue';

/** Documents one check reads. More than this and the rest are listed as not compared. */
export const CROSS_CHECK_MAX_DOCUMENTS = 12;
/** Characters of each document sent to the model. */
const TEXT_PER_DOCUMENT = 6000;
/** Scans sent as images, across the whole check. */
const MAX_IMAGES = 6;
const MAX_FINDINGS = 20;
/** A queued check older than this was interrupted (restart) and can be run again. */
const QUEUED_TIMEOUT_MS = 10 * 60 * 1000;

interface SourceMeta {
  itemId: string;
  filename: string;
  digest: string;
}
export interface CrossCheckSource {
  number: number;
  itemId: string;
  serial: number | null;
  head: string;
  filename: string;
  /** TEXT, IMAGE, or why it took no part in the comparison. */
  read: 'TEXT' | 'IMAGE' | 'UNREADABLE' | 'NOT_COMPARED';
  note: string;
}
export interface CrossCheckFinding {
  title: string;
  detail: string;
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  documents: Array<{
    number: number;
    filename: string;
    itemId: string;
    serial: number | null;
  }>;
}

const POINTS = new Map(
  ENTRY_CATEGORIES.flatMap((c) => c.items).map((i) => [i.id, i] as const),
);

/**
 * Model output is text or a number; anything else is not a value. Scans go to
 * the model unmasked, so an identity number it copied out is masked here.
 */
const text = (value: unknown, max: number) =>
  maskIdentityNumbers(
    typeof value === 'string' || typeof value === 'number' ? String(value) : '',
  )
    .trim()
    .slice(0, max);

/**
 * Keeps only what a cross-register finding has to be: a contradiction between
 * at least two of the documents that were actually compared. Anything about a
 * single document belongs to that point's own scrutiny and is dropped here.
 */
export function crossCheckFindings(
  raw: unknown,
  compared: CrossCheckSource[],
): CrossCheckFinding[] {
  if (!Array.isArray(raw)) return [];
  const byNumber = new Map(compared.map((s) => [s.number, s] as const));
  const out: CrossCheckFinding[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const title = text(item.title, 200);
    const detail = text(item.detail, 2000);
    if (!title || !detail) continue;
    const numbers = Array.isArray(item.documents)
      ? [...new Set(item.documents.map((n) => Number(n)))].filter((n) =>
          byNumber.has(n),
        )
      : [];
    if (numbers.length < 2) continue;
    const severity = ['HIGH', 'MEDIUM', 'LOW'].includes(String(item.severity))
      ? (String(item.severity) as CrossCheckFinding['severity'])
      : 'MEDIUM';
    out.push({
      title,
      detail,
      severity,
      documents: numbers
        .sort((a, b) => a - b)
        .map((n) => {
          const s = byNumber.get(n)!;
          return {
            number: n,
            filename: s.filename,
            itemId: s.itemId,
            serial: s.serial,
          };
        }),
    });
    if (out.length >= MAX_FINDINGS) break;
  }
  const rank = { HIGH: 0, MEDIUM: 1, LOW: 2 };
  return out
    .map((finding, index) => ({ finding, index }))
    .sort(
      (a, b) =>
        rank[a.finding.severity] - rank[b.finding.severity] ||
        a.index - b.index,
    )
    .map((x) => x.finding);
}

const SYSTEM_PROMPT = [
  'You are a senior Indian statutory compliance auditor.',
  'You are given several documents of ONE establishment for ONE audit: registers, returns, challans, licences.',
  'Your only task is to find where these documents CONTRADICT EACH OTHER. Examples:',
  '- headcount in the muster roll differs from the wage register, the PF ECR/challan or the ESI contribution record;',
  '- wages in the wage register do not support the PF or ESI contribution paid;',
  '- the same month, employee, establishment code or licence number is stated differently in two documents;',
  '- a payment date in a challan is later than the date a register or return claims.',
  'Rules:',
  '- Report a finding only when the figures or words are present in the documents. Quote them, naming each document by its number.',
  '- Every finding must involve at least two documents. Do not report a problem that concerns one document alone.',
  '- Documents for different months or different subjects are not a contradiction. If the documents cannot be compared, return no findings and say so in the summary.',
  '- Do not invent numbers, names or dates.',
  'Return ONLY valid JSON with keys:',
  '  "summary": string (2-3 sentences: what was compared and the overall result),',
  '  "findings": array of { "title": string, "detail": string (the contradiction, with the quoted figures), "severity": "HIGH" | "MEDIUM" | "LOW", "documents": number[] (the document numbers involved) }',
].join('\n');

@Injectable()
export class StatutoryEntryCrossCheckService {
  /** One check at a time: each is a large model call. */
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly ds: DataSource,
    private readonly entry: StatutoryAuditEntryService,
    @Optional() private readonly aiCore?: AiCoreService,
  ) {}

  /**
   * What there is to compare, without the files: for an online audit the
   * latest document of each point, for a physical one each onsite artifact.
   * The same file uploaded against several points is compared once.
   */
  private async sources(session: any, id: string): Promise<SourceMeta[]> {
    const rows: any[] =
      session.audit_mode === 'ONLINE'
        ? await this.ds.query(
            `SELECT DISTINCT ON (item_id) item_id, filename, md5(content) AS digest
               FROM audit_entry_documents WHERE audit_id=$1
              ORDER BY item_id, revision DESC`,
            [id],
          )
        : await this.ds.query(
            'SELECT item_id, filename, md5(content) AS digest FROM audit_entry_evidence WHERE audit_id=$1',
            [id],
          );
    const order = new Map(
      ENTRY_CATEGORIES.flatMap((c) => c.items).map((i, n) => [i.id, n]),
    );
    const seen = new Set<string>();
    return (Array.isArray(rows) ? rows : [])
      .map((r) => ({
        itemId: String(r.item_id),
        filename: String(r.filename || ''),
        digest: String(r.digest || ''),
      }))
      .sort(
        (a, b) =>
          (order.get(a.itemId) ?? Number.MAX_SAFE_INTEGER) -
            (order.get(b.itemId) ?? Number.MAX_SAFE_INTEGER) ||
          a.itemId.localeCompare(b.itemId),
      )
      .filter((s) => {
        if (!s.digest || seen.has(s.digest)) return false;
        seen.add(s.digest);
        return true;
      });
  }

  private token(sources: SourceMeta[]): string {
    return createHash('sha1')
      .update(
        sources
          .map((s) => `${s.itemId}:${s.digest}`)
          .sort()
          .join('|'),
      )
      .digest('hex');
  }

  private async row(id: string) {
    try {
      const [row] = await this.ds.query(
        'SELECT state, source_token, sources, findings, summary, failure_reason, model, updated_at FROM audit_entry_cross_checks WHERE audit_id=$1',
        [id],
      );
      return row;
    } catch {
      // Table not there yet: the page shows "not run", never an error.
      return undefined;
    }
  }

  private interrupted(row: any): boolean {
    return (
      row?.state === 'QUEUED' &&
      Date.now() - new Date(row.updated_at).getTime() > QUEUED_TIMEOUT_MS
    );
  }

  async read(user: ReqUser, id: string) {
    const session = await this.entry.auditorSession(user, id);
    const base = {
      configured: !!this.aiCore,
      limit: CROSS_CHECK_MAX_DOCUMENTS,
      mode: session?.audit_mode === 'ONLINE' ? 'ONLINE' : 'PHYSICAL',
    };
    if (!session) return { ...base, state: 'NONE', available: 0, stale: false };
    const sources = await this.sources(session, id);
    const row = await this.row(id);
    if (!row)
      return {
        ...base,
        state: 'NONE',
        available: sources.length,
        stale: false,
      };
    const interrupted = this.interrupted(row);
    return {
      ...base,
      available: sources.length,
      state: interrupted ? 'FAILED' : row.state,
      // A result about documents that have since been added to or replaced.
      stale: row.state !== 'QUEUED' && row.source_token !== this.token(sources),
      summary: row.summary || '',
      findings: Array.isArray(row.findings) ? row.findings : [],
      sources: Array.isArray(row.sources) ? row.sources : [],
      failureReason: interrupted
        ? 'The check was interrupted before it finished. Run it again.'
        : row.failure_reason || '',
      model: row.model || null,
      updatedAt: row.updated_at,
    };
  }

  /** Queue a check. Returns at once; the result is read with read(). */
  async run(user: ReqUser, id: string) {
    if (!this.aiCore)
      throw new BadRequestException(
        'AI scrutiny service is not configured on this server',
      );
    const session = await this.entry.auditorSession(user, id, true);
    const all = await this.sources(session, id);
    if (all.length < 2)
      throw new BadRequestException(
        session.audit_mode === 'ONLINE'
          ? 'A cross-register check compares documents with each other. It needs at least two different documents uploaded by the auditee on this audit.'
          : 'A cross-register check compares documents with each other. Upload onsite artifacts on at least two points first.',
      );
    const existing = await this.row(id);
    if (existing?.state === 'QUEUED' && !this.interrupted(existing))
      return { state: 'QUEUED', documents: 0, notCompared: 0, running: true };
    const chosen = all.slice(0, CROSS_CHECK_MAX_DOCUMENTS);
    const token = this.token(all);
    await this.ds.query(
      `INSERT INTO audit_entry_cross_checks(audit_id,state,source_token,requested_by) VALUES($1,'QUEUED',$2,$3)
       ON CONFLICT(audit_id) DO UPDATE SET state='QUEUED',source_token=EXCLUDED.source_token,requested_by=EXCLUDED.requested_by,failure_reason='',updated_at=now()`,
      [id, token, user.userId],
    );
    this.chain = this.chain
      .then(() => this.execute(id, session, all, token))
      .catch(() => undefined);
    return {
      state: 'QUEUED',
      documents: chosen.length,
      notCompared: all.length - chosen.length,
      running: false,
    };
  }

  private async content(
    session: any,
    id: string,
    itemId: string,
  ): Promise<Buffer | null> {
    const [row] =
      session.audit_mode === 'ONLINE'
        ? await this.ds.query(
            'SELECT content FROM audit_entry_documents WHERE audit_id=$1 AND item_id=$2 ORDER BY revision DESC LIMIT 1',
            [id, itemId],
          )
        : await this.ds.query(
            'SELECT content FROM audit_entry_evidence WHERE audit_id=$1 AND item_id=$2',
            [id, itemId],
          );
    return row?.content ? (row.content as Buffer) : null;
  }

  private async store(
    id: string,
    token: string,
    state: 'READY' | 'FAILED',
    values: {
      sources?: CrossCheckSource[];
      findings?: CrossCheckFinding[];
      summary?: string;
      failure?: string;
      model?: string | null;
    },
  ) {
    try {
      // Only the run that queued this token may write its result: a newer
      // request for a changed set of documents must not be overwritten.
      await this.ds.query(
        `UPDATE audit_entry_cross_checks
            SET state=$3, sources=$4::jsonb, findings=$5::jsonb, summary=$6, failure_reason=$7, model=$8, updated_at=now()
          WHERE audit_id=$1 AND source_token=$2 AND state='QUEUED'`,
        [
          id,
          token,
          state,
          JSON.stringify(values.sources || []),
          JSON.stringify(values.findings || []),
          values.summary || '',
          values.failure || '',
          values.model || null,
        ],
      );
    } catch {
      // Left as QUEUED, it reads as interrupted after the timeout.
    }
  }

  private async execute(
    id: string,
    session: any,
    all: SourceMeta[],
    token: string,
  ) {
    const sources: CrossCheckSource[] = [];
    try {
      const parts: string[] = [];
      const images: string[] = [];
      for (let n = 0; n < all.length; n++) {
        const meta = all[n];
        const point = POINTS.get(meta.itemId);
        const source: CrossCheckSource = {
          number: n + 1,
          itemId: meta.itemId,
          serial: point?.serial ?? null,
          head: point?.head || '',
          filename: meta.filename,
          read: 'NOT_COMPARED',
          note: '',
        };
        sources.push(source);
        if (n >= CROSS_CHECK_MAX_DOCUMENTS) {
          source.note = `Not compared: a check reads the first ${CROSS_CHECK_MAX_DOCUMENTS} documents.`;
          continue;
        }
        const content = await this.content(session, id, meta.itemId);
        if (!content) {
          source.read = 'UNREADABLE';
          source.note = 'The file is no longer on this point.';
          continue;
        }
        // The reader fits the text to the budget itself: a long register keeps
        // its closing pages (totals, signatures) and says which pages it left out.
        const read = await readDocumentContent(content, undefined, {
          maxChars: TEXT_PER_DOCUMENT,
        });
        if (read.mode === 'NONE') {
          source.read = 'UNREADABLE';
          source.note = read.reason;
        } else if (read.mode === 'VISION') {
          if (images.length >= MAX_IMAGES) {
            source.note = `Not compared: a check reads at most ${MAX_IMAGES} scanned pages.`;
            continue;
          }
          const take = read.images.slice(
            0,
            Math.min(2, MAX_IMAGES - images.length),
          );
          const first = images.length + 1;
          images.push(...take);
          source.read = 'IMAGE';
          source.note =
            'Read as a scanned image; check the figures against the original.';
          parts.push(
            `Document ${source.number}: ${source.filename}\nUploaded for: ${source.head || 'a checklist point'}${point?.relevantForm ? ` (${point.relevantForm})` : ''}\nContent: attached image(s) ${first}${take.length > 1 ? `-${first + take.length - 1}` : ''}.`,
          );
        } else {
          source.read = 'TEXT';
          source.note = read.partial
            ? `Only part of the document was read (${read.partial}).`
            : '';
          parts.push(
            `Document ${source.number}: ${source.filename}\nUploaded for: ${source.head || 'a checklist point'}${point?.relevantForm ? ` (${point.relevantForm})` : ''}\nContent:\n${read.text}`,
          );
        }
      }
      const compared = sources.filter(
        (s) => s.read === 'TEXT' || s.read === 'IMAGE',
      );
      if (compared.length < 2) {
        await this.store(id, token, 'FAILED', {
          sources,
          failure:
            compared.length === 1
              ? 'AI could read only one of the documents, so there was nothing to compare it with. Ask for readable copies of the others, or compare them yourself.'
              : 'AI could not read any of the documents. Ask for readable copies, or compare them yourself.',
        });
        return;
      }
      const report: { failure?: AiFailureKind } = {};
      const completion = await this.aiCore!.completeWithTracking(
        SYSTEM_PROMPT,
        maskIdentityNumbers(
          [
            `Audit mode: ${session.audit_mode === 'ONLINE' ? 'Online document audit' : 'Physical onsite audit'}`,
            `Documents to compare: ${compared.length}`,
            ...parts,
          ].join('\n\n'),
        ),
        {
          clientId: await this.entry.clientOf(id),
          module: 'audit-cross-check',
        },
        {
          images: images.length ? images : undefined,
          maxTokens: 1800,
          report,
        },
      );
      if (!completion) {
        await this.store(id, token, 'FAILED', {
          sources,
          failure: report.failure
            ? `${aiFailureText(report.failure)} You can compare the documents yourself meanwhile.`
            : 'AI scrutiny is not configured yet. Configure the AI API key in AI Settings, or compare the documents yourself.',
        });
        return;
      }
      let parsed: Record<string, unknown> | null = null;
      try {
        const value: unknown = JSON.parse(completion.content || '');
        if (value && typeof value === 'object' && !Array.isArray(value))
          parsed = value as Record<string, unknown>;
      } catch {
        parsed = null;
      }
      // An unreadable reply must not read as "no contradictions found".
      if (!parsed || !Array.isArray(parsed.findings)) {
        await this.store(id, token, 'FAILED', {
          sources,
          failure:
            'The cross-register check returned no usable result. Compare the documents yourself or run it again.',
          model: completion.model,
        });
        return;
      }
      await this.store(id, token, 'READY', {
        sources,
        findings: crossCheckFindings(parsed.findings, compared),
        summary: text(parsed.summary, 2000),
        model: completion.model,
      });
    } catch {
      await this.store(id, token, 'FAILED', {
        sources,
        failure: 'The check stopped unexpectedly. Run it again.',
      });
    }
  }
}
