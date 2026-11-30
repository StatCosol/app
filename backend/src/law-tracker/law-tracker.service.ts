import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { DataSource, EntityManager } from 'typeorm';
import { AiCoreService } from '../ai/ai-core.service';
import { MinimumWageService } from '../contractor/contractor-employees/minimum-wage.service';
import { EmailService } from '../email/email.service';
import { CronLockService } from '../common/services/cron-lock.service';
import { extractComplianceNotifications } from '../client-contacts/compliance-news-extractor';
import {
  assertSafeUrl,
  guardedFetch,
  GuardedFetchDeps,
  GuardedFetchResult,
  isValidAllowHost,
  normalizeHost,
  parseRobots,
  robotsAllows,
  RobotsRules,
  UnsafeUrlError,
} from './law-fetch-guard';
import { extractDocumentText, itemKeyFor, sha256 } from './law-document-text';
import {
  buildTriagePrompt,
  LawChangeType,
  parseTriageResponse,
  ProposedWageRow,
  TRIAGE_SYSTEM_PROMPT,
  WAGE_CHANGE_TYPES,
} from './law-triage';
import { LAW_SOURCE_SEEDS } from './law-source-seeds';
import {
  AddAllowedHostDto,
  ApproveProposalDto,
  CreateLawSourceDto,
  RejectProposalDto,
  UpdateContentChangeRequestDto,
  UpdateLawSourceDto,
} from './law-tracker.dto';

/** Documents fetched per source per run; the rest wait for the next run. */
export const MAX_DOCS_PER_SOURCE = 10;
/** Minimum gap between two requests to the same host. */
export const MIN_HOST_GAP_MS = 2000;
const MAX_CRAWL_DELAY_MS = 10_000;
const TRIAGE_BATCH = 30;

const CCR_TARGET: Record<string, string> = {
  REGISTER_FORM: 'REGISTER',
  CHECKLIST: 'CHECKLIST',
  RETURN_DUE_DATE: 'RETURN_CALENDAR',
  THRESHOLD: 'APPLICABILITY',
  NEW_RULE: 'RULE_REVIEW',
  OTHER: 'RULE_REVIEW',
};

type Actor = {
  id?: string | null;
  userId?: string | null;
  email?: string | null;
};
const actorId = (u: Actor | undefined) => u?.id ?? u?.userId ?? null;

interface SourceRow {
  id: string;
  code: string;
  label: string;
  url: string;
  kind: 'LISTING' | 'DOCUMENT';
  state_code: string | null;
  etag: string | null;
  last_modified: string | null;
  baseline_done: boolean;
}

interface RunCtx {
  extraHosts: string[];
  robots: Map<string, RobotsRules>;
  lastHit: Map<string, number>;
}

/** TypeORM's postgres driver returns [rows, rowCount] for UPDATE/DELETE, plain rows otherwise. */
export function affectedRows(res: unknown): number {
  if (
    Array.isArray(res) &&
    res.length === 2 &&
    Array.isArray(res[0]) &&
    typeof res[1] === 'number'
  )
    return res[1];
  return Array.isArray(res) ? res.length : 0;
}

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!,
  );
}

@Injectable()
export class LawTrackerService {
  private readonly log = new Logger(LawTrackerService.name);
  /** Overridable in tests: no network, no real clock. */
  fetchDeps: GuardedFetchDeps = {};
  sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  now = () => Date.now();
  private seeded = false;

  constructor(
    private readonly ds: DataSource,
    private readonly ai: AiCoreService,
    private readonly minWages: MinimumWageService,
    private readonly email: EmailService,
    private readonly cronLock: CronLockService,
    private readonly config: ConfigService,
  ) {}

  /** Off unless production, or LAW_TRACKER_ENABLED=true. LAW_TRACKER_ENABLED=false always wins. */
  isEnabled(): boolean {
    const flag = String(
      this.config.get('LAW_TRACKER_ENABLED') ?? '',
    ).toLowerCase();
    if (flag === 'false') return false;
    if (flag === 'true') return true;
    return this.config.get('NODE_ENV') === 'production';
  }

  @Cron('0 30 6 * * *', { timeZone: 'Asia/Kolkata', name: 'law-tracker-daily' })
  async dailyRun(): Promise<void> {
    if (!this.isEnabled()) return;
    await this.cronLock.runExclusive('law-tracker-daily', async () => {
      try {
        const r = await this.runAll();
        this.log.log(`[law-tracker] ${JSON.stringify(r)}`);
      } catch (e) {
        this.log.error(`[law-tracker] run failed: ${(e as Error).message}`);
      }
    });
  }

  /* ─────────────── Sources & hosts ─────────────── */

  async ensureSeeded(): Promise<void> {
    if (this.seeded) return;
    for (const s of LAW_SOURCE_SEEDS) {
      await this.ds.query(
        `INSERT INTO law_sources(code,label,url,kind,category,state_code)
         VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (code) DO NOTHING`,
        [s.code, s.label, s.url, s.kind, s.category, s.stateCode],
      );
    }
    this.seeded = true;
  }

  async extraHosts(): Promise<string[]> {
    const rows: Array<{ host: string }> = await this.ds.query(
      'SELECT host FROM law_allowed_hosts',
    );
    return rows.map((r) => r.host);
  }

  async listSources() {
    await this.ensureSeeded();
    return this.ds.query(
      `SELECT s.id, s.code, s.label, s.url, s.kind, s.category, s.state_code AS "stateCode",
              s.is_active AS "isActive", s.last_checked_at AS "lastCheckedAt",
              s.last_status AS "lastStatus", s.last_error AS "lastError",
              (SELECT COUNT(*)::int FROM law_source_items i WHERE i.source_id = s.id AND i.status <> 'BASELINE') AS "itemCount"
         FROM law_sources s ORDER BY s.is_active DESC, s.category, s.label`,
    );
  }

  async createSource(dto: CreateLawSourceDto, user?: Actor) {
    const url = await this.checkSourceUrl(dto.url);
    const base = dto.label
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 40);
    const code = `${base || 'SOURCE'}_${sha256(url).slice(0, 6).toUpperCase()}`;
    const [row] = await this.ds.query(
      `INSERT INTO law_sources(code,label,url,kind,category,state_code,created_by)
       VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (code) DO NOTHING RETURNING id`,
      [
        code,
        dto.label.trim(),
        url,
        dto.kind ?? 'LISTING',
        dto.category ?? 'OTHER',
        dto.stateCode?.toUpperCase() ?? null,
        actorId(user),
      ],
    );
    if (!row) throw new ConflictException('This source already exists');
    return { id: row.id, code };
  }

  async updateSource(id: string, dto: UpdateLawSourceDto) {
    const url =
      dto.url !== undefined ? await this.checkSourceUrl(dto.url) : undefined;
    const res = await this.ds.query(
      `UPDATE law_sources SET
         label = COALESCE($2, label), url = COALESCE($3, url), kind = COALESCE($4, kind),
         category = COALESCE($5, category),
         state_code = CASE WHEN $7 THEN $6 ELSE state_code END,
         is_active = COALESCE($8, is_active),
         etag = CASE WHEN $3 IS NULL THEN etag ELSE NULL END,
         last_modified = CASE WHEN $3 IS NULL THEN last_modified ELSE NULL END,
         updated_at = now()
       WHERE id = $1 RETURNING id`,
      [
        id,
        dto.label ?? null,
        url ?? null,
        dto.kind ?? null,
        dto.category ?? null,
        dto.stateCode ? dto.stateCode.toUpperCase() : null,
        dto.stateCode !== undefined,
        dto.isActive ?? null,
      ],
    );
    if (!affectedRows(res)) throw new NotFoundException('Source not found');
    return { ok: true };
  }

  private async checkSourceUrl(raw: string): Promise<string> {
    try {
      return assertSafeUrl(raw.trim(), await this.extraHosts()).href;
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
  }

  async listAllowedHosts() {
    return this.ds.query(
      `SELECT host, note, created_at AS "createdAt" FROM law_allowed_hosts ORDER BY host`,
    );
  }

  async addAllowedHost(dto: AddAllowedHostDto, user?: Actor) {
    const host = normalizeHost(dto.host);
    if (!isValidAllowHost(host))
      throw new BadRequestException(
        'Enter a plain host name such as labour.example.org (no IPs, ports or paths)',
      );
    await this.ds.query(
      `INSERT INTO law_allowed_hosts(host,note,added_by) VALUES($1,$2,$3)
       ON CONFLICT (host) DO UPDATE SET note = EXCLUDED.note`,
      [host, dto.note ?? null, actorId(user)],
    );
    return { host };
  }

  async removeAllowedHost(host: string) {
    await this.ds.query('DELETE FROM law_allowed_hosts WHERE host = $1', [
      normalizeHost(host),
    ]);
    return { ok: true };
  }

  /* ─────────────── Fetching ─────────────── */

  async runAll(onlySourceId?: string) {
    await this.ensureSeeded();
    const sources: SourceRow[] = await this.ds.query(
      `SELECT id, code, label, url, kind, state_code, etag, last_modified, baseline_done
         FROM law_sources WHERE is_active = true ${onlySourceId ? 'AND id = $1' : ''}
         ORDER BY last_checked_at NULLS FIRST`,
      onlySourceId ? [onlySourceId] : [],
    );
    if (onlySourceId && !sources.length)
      throw new NotFoundException('Active source not found');
    const ctx: RunCtx = {
      extraHosts: await this.extraHosts(),
      robots: new Map(),
      lastHit: new Map(),
    };
    let discovered = 0;
    let fetched = 0;
    for (const s of sources) {
      try {
        discovered += await this.checkSource(s, ctx);
        fetched += await this.fetchPendingItems(s, ctx);
      } catch (e) {
        await this.setSourceStatus(s.id, 'ERROR', (e as Error).message);
      }
    }
    const triage = await this.triagePending();
    return { sources: sources.length, discovered, fetched, ...triage };
  }

  private async setSourceStatus(
    id: string,
    status: string,
    error: string | null = null,
  ) {
    await this.ds.query(
      `UPDATE law_sources SET last_status=$2, last_error=$3, last_checked_at=now(), updated_at=now() WHERE id=$1`,
      [id, status, error?.slice(0, 1000) ?? null],
    );
  }

  /** Politeness: robots.txt per host, at least MIN_HOST_GAP_MS (or Crawl-delay) between hits. */
  private async politeFetch(
    url: string,
    ctx: RunCtx,
    opts: { etag?: string | null; lastModified?: string | null } = {},
  ) {
    const u = assertSafeUrl(url, ctx.extraHosts);
    let rules = ctx.robots.get(u.host);
    if (!rules) {
      await this.waitForHost(u.host, ctx, MIN_HOST_GAP_MS);
      try {
        const r = await guardedFetch(
          `https://${u.host}/robots.txt`,
          {
            extraHosts: ctx.extraHosts,
            maxBytes: 256 * 1024,
            timeoutMs: 10_000,
            accept: 'text/plain',
          },
          this.fetchDeps,
        );
        rules = parseRobots(r.body.toString('utf8'));
      } catch {
        rules = { allow: [], disallow: [], crawlDelaySec: null };
      }
      ctx.robots.set(u.host, rules);
    }
    if (!robotsAllows(rules, u.pathname + u.search)) return null;
    const gap = Math.min(
      MAX_CRAWL_DELAY_MS,
      Math.max(MIN_HOST_GAP_MS, (rules.crawlDelaySec ?? 0) * 1000),
    );
    await this.waitForHost(u.host, ctx, gap);
    return guardedFetch(
      u.href,
      { extraHosts: ctx.extraHosts, ...opts },
      this.fetchDeps,
    );
  }

  private async waitForHost(host: string, ctx: RunCtx, gap: number) {
    const last = ctx.lastHit.get(host);
    if (last != null) {
      const wait = last + gap - this.now();
      if (wait > 0) await this.sleep(wait);
    }
    ctx.lastHit.set(host, this.now());
  }

  /** Returns the number of new items recorded for this source. */
  async checkSource(s: SourceRow, ctx: RunCtx): Promise<number> {
    const res = await this.politeFetch(s.url, ctx, {
      etag: s.etag,
      lastModified: s.last_modified,
    });
    if (!res) {
      await this.setSourceStatus(s.id, 'ROBOTS_DISALLOWED');
      return 0;
    }
    if (res.notModified) {
      await this.setSourceStatus(s.id, 'NOT_MODIFIED');
      return 0;
    }
    let added = 0;
    if (s.kind === 'DOCUMENT') {
      added = (await this.storeDocument(s, s.url, s.label, res, true)) ? 1 : 0;
    } else {
      const links = extractComplianceNotifications(
        res.body.toString('utf8'),
        res.finalUrl,
      ).filter((l) => {
        try {
          assertSafeUrl(l.url, ctx.extraHosts);
          return true;
        } catch {
          return false;
        }
      });
      // First look at a listing records what is already there as a baseline
      // instead of sending the whole archive to the AI.
      const status = s.baseline_done ? 'NEW' : 'BASELINE';
      for (const l of links) {
        const rows = await this.ds.query(
          `INSERT INTO law_source_items(source_id,item_key,url,title,status)
           VALUES($1,$2,$3,$4,$5) ON CONFLICT (item_key) DO NOTHING RETURNING id`,
          [s.id, itemKeyFor(l.url), l.url, l.title.slice(0, 1000), status],
        );
        if (rows.length && status === 'NEW') added++;
      }
    }
    await this.ds.query(
      `UPDATE law_sources SET etag=$2, last_modified=$3, baseline_done=true, last_status='OK',
         last_error=NULL, last_checked_at=now(), updated_at=now() WHERE id=$1`,
      [s.id, res.etag, res.lastModified],
    );
    return added;
  }

  /** Fetch the documents behind NEW listing items, oldest first, capped per run. */
  async fetchPendingItems(s: SourceRow, ctx: RunCtx): Promise<number> {
    const items: Array<{ id: string; url: string; title: string | null }> =
      await this.ds.query(
        `SELECT id, url, title FROM law_source_items
        WHERE source_id=$1 AND status='NEW' AND fetched_at IS NULL
        ORDER BY discovered_at LIMIT $2`,
        [s.id, MAX_DOCS_PER_SOURCE],
      );
    let n = 0;
    for (const it of items) {
      try {
        const res = await this.politeFetch(it.url, ctx);
        if (!res) {
          await this.ds.query(
            `UPDATE law_source_items SET status='SKIPPED_ROBOTS', fetched_at=now() WHERE id=$1`,
            [it.id],
          );
          continue;
        }
        await this.storeContent(it.id, res);
        n++;
      } catch (e) {
        await this.ds.query(
          `UPDATE law_source_items SET status='FAILED', triage_error=$2, fetched_at=now() WHERE id=$1`,
          [it.id, (e as Error).message.slice(0, 1000)],
        );
      }
    }
    return n;
  }

  /** DOCUMENT sources: a changed file at the same URL is a new item; same bytes are not. */
  private async storeDocument(
    s: SourceRow,
    url: string,
    title: string,
    res: GuardedFetchResult,
    _doc: boolean,
  ) {
    const docHash = sha256(res.body);
    const key = sha256(`${url}\n${docHash}`);
    const rows = await this.ds.query(
      `INSERT INTO law_source_items(source_id,item_key,url,title,status)
       VALUES($1,$2,$3,$4,'NEW') ON CONFLICT (item_key) DO NOTHING RETURNING id`,
      [s.id, key, url, title],
    );
    if (!rows.length) return false;
    await this.storeContent(rows[0].id, res);
    return true;
  }

  /**
   * Store bytes, hash and text. The same document reached through another
   * URL (or source) is marked DUPLICATE and never triaged twice.
   */
  async storeContent(
    itemId: string,
    res: GuardedFetchResult,
  ): Promise<'STORED' | 'DUPLICATE'> {
    const docHash = sha256(res.body);
    const [dup] = await this.ds.query(
      `SELECT id FROM law_source_items WHERE doc_hash=$1 AND status <> 'DUPLICATE' AND id <> $2 LIMIT 1`,
      [docHash, itemId],
    );
    if (dup) {
      await this.markDuplicate(itemId, docHash, dup.id);
      return 'DUPLICATE';
    }
    let text: string | null = null;
    let pageCount: number | null = null;
    let err: string | null = null;
    try {
      const out = await extractDocumentText(
        res.body,
        res.contentType,
        res.finalUrl,
      );
      text = out.text;
      pageCount = out.pageCount;
    } catch (e) {
      err = `Text extraction failed: ${(e as Error).message}`.slice(0, 1000);
    }
    try {
      await this.ds.query(
        `UPDATE law_source_items SET doc_hash=$2, content_type=$3, byte_size=$4, page_count=$5,
           raw_content=$6, text_content=$7, triage_error=$8, fetched_at=now() WHERE id=$1`,
        [
          itemId,
          docHash,
          res.contentType.slice(0, 120),
          res.body.length,
          pageCount,
          res.body,
          text,
          err,
        ],
      );
    } catch (e: any) {
      if (e?.code !== '23505') throw e;
      const [winner] = await this.ds.query(
        `SELECT id FROM law_source_items WHERE doc_hash=$1 AND status <> 'DUPLICATE' LIMIT 1`,
        [docHash],
      );
      await this.markDuplicate(itemId, docHash, winner?.id ?? null);
      return 'DUPLICATE';
    }
    return 'STORED';
  }

  private async markDuplicate(
    itemId: string,
    docHash: string,
    of: string | null,
  ) {
    await this.ds.query(
      `UPDATE law_source_items SET status='DUPLICATE', doc_hash=$2, duplicate_of=$3, fetched_at=now() WHERE id=$1`,
      [itemId, docHash, of],
    );
  }

  /* ─────────────── AI triage ─────────────── */

  async triagePending(
    limit = TRIAGE_BATCH,
  ): Promise<{ triaged: number; aiOff: boolean }> {
    const items: Array<{ id: string }> = await this.ds.query(
      `SELECT id FROM law_source_items WHERE status IN ('NEW','AWAITING_AI') AND fetched_at IS NOT NULL
        ORDER BY discovered_at LIMIT $1`,
      [limit],
    );
    if (!items.length) return { triaged: 0, aiOff: false };
    if (!(await this.ai.isReady())) {
      // Items stay stored with their text; the summary is filled in once AI is configured.
      await this.ds.query(
        `UPDATE law_source_items SET status='AWAITING_AI', triage_error='AI is not configured' WHERE id = ANY($1::uuid[])`,
        [items.map((i) => i.id)],
      );
      return { triaged: 0, aiOff: true };
    }
    let triaged = 0;
    for (const it of items) if (await this.triageItem(it.id)) triaged++;
    return { triaged, aiOff: false };
  }

  async triageItem(itemId: string): Promise<boolean> {
    const [item] = await this.ds.query(
      `SELECT i.id, i.url, i.title, i.text_content, s.label AS source_label, s.state_code
         FROM law_source_items i JOIN law_sources s ON s.id = i.source_id WHERE i.id=$1`,
      [itemId],
    );
    if (!item) throw new NotFoundException('Item not found');
    const text: string = item.text_content ?? '';
    if (text.replace(/\[\[Page \d+\]\]/g, '').trim().length < 40) {
      await this.saveTriage(
        itemId,
        {
          relevant: true,
          summary: null,
          proposals: [
            {
              changeType: 'OTHER',
              status: 'NEEDS_READING',
              stateCodes: item.state_code ? [item.state_code] : [],
              acts: [],
              effectiveDate: null,
              confidence: 0,
              title: item.title || 'Needs reading',
              summary:
                'No machine-readable text (possibly a scanned document). Read the source.',
              sourceQuote: null,
              sourcePage: null,
              payload: null,
              warnings: ['No extractable text'],
            },
          ],
        },
        null,
      );
      return true;
    }
    const result = await this.ai.completeWithTracking(
      TRIAGE_SYSTEM_PROMPT,
      buildTriagePrompt({
        sourceLabel: item.source_label,
        sourceStateCode: item.state_code,
        title: item.title,
        url: item.url,
        text,
      }),
      { module: 'LAW_TRACKER' },
    );
    if (!result) {
      await this.ds.query(
        `UPDATE law_source_items SET status='AWAITING_AI', triage_error='AI call failed; will retry' WHERE id=$1`,
        [itemId],
      );
      return false;
    }
    await this.saveTriage(
      itemId,
      parseTriageResponse(result.content, text, item.state_code),
      result.model,
    );
    return true;
  }

  private async saveTriage(
    itemId: string,
    outcome: ReturnType<typeof parseTriageResponse>,
    model: string | null,
  ) {
    await this.ds.transaction(async (m) => {
      // Re-triage replaces only undecided proposals; decisions are history.
      await m.query(
        `DELETE FROM law_change_proposals WHERE item_id=$1 AND status IN ('PENDING','NEEDS_READING')`,
        [itemId],
      );
      for (const p of outcome.proposals) {
        await m.query(
          `INSERT INTO law_change_proposals(item_id,change_type,status,state_codes,acts,effective_date,confidence,
             title,summary,source_quote,source_page,ai_payload,warnings)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            itemId,
            p.changeType,
            p.status,
            p.stateCodes,
            p.acts,
            p.effectiveDate,
            p.confidence,
            p.title,
            p.summary,
            p.sourceQuote,
            p.sourcePage,
            p.payload ? JSON.stringify(p.payload) : null,
            JSON.stringify(p.warnings),
          ],
        );
      }
      const status = !outcome.relevant
        ? 'IRRELEVANT'
        : outcome.proposals.some((p) => p.status === 'PENDING')
          ? 'TRIAGED'
          : 'NEEDS_READING';
      await m.query(
        `UPDATE law_source_items SET status=$2, ai_summary=$3, ai_model=$4, triage_error=NULL, triaged_at=now() WHERE id=$1`,
        [itemId, status, outcome.summary, model],
      );
    });
  }

  /* ─────────────── Queue ─────────────── */

  async affectedCounts(
    stateCodes: string[],
    m: EntityManager | DataSource = this.ds,
  ) {
    const [row] = await m.query(
      `SELECT COUNT(DISTINCT b.clientid)::int AS clients, COUNT(*)::int AS branches
         FROM client_branches b JOIN clients c ON c.id = b.clientid
        WHERE b.isdeleted = false AND b.isactive = true AND c.is_deleted = false AND COALESCE(c.is_active, true)
          AND (cardinality($1::text[]) = 0 OR UPPER(b.statecode) = ANY($1::text[]))`,
      [stateCodes],
    );
    return { clients: row?.clients ?? 0, branches: row?.branches ?? 0 };
  }

  async summary() {
    const [p] = await this.ds.query(
      `SELECT COUNT(*) FILTER (WHERE status='PENDING')::int AS pending,
              COUNT(*) FILTER (WHERE status='NEEDS_READING')::int AS "needsReading"
         FROM law_change_proposals`,
    );
    const [i] = await this.ds.query(
      `SELECT COUNT(*) FILTER (WHERE status='AWAITING_AI')::int AS "awaitingAi",
              COUNT(*) FILTER (WHERE status='FAILED')::int AS failed
         FROM law_source_items`,
    );
    const [c] = await this.ds.query(
      `SELECT COUNT(*) FILTER (WHERE status IN ('OPEN','IN_PROGRESS'))::int AS "openChangeRequests" FROM law_content_change_requests`,
    );
    return {
      ...p,
      ...i,
      ...c,
      enabled: this.isEnabled(),
      aiReady: await this.ai.isReady(),
    };
  }

  async listItems(status?: string) {
    return this.ds.query(
      `SELECT i.id, i.url, i.title, i.status, i.ai_summary AS "aiSummary", i.triage_error AS "triageError",
              i.content_type AS "contentType", i.byte_size AS "byteSize", i.page_count AS "pageCount",
              i.discovered_at AS "discoveredAt", i.fetched_at AS "fetchedAt", i.triaged_at AS "triagedAt",
              s.label AS "sourceLabel", s.state_code AS "stateCode"
         FROM law_source_items i JOIN law_sources s ON s.id = i.source_id
        WHERE i.status <> 'BASELINE' AND ($1::text IS NULL OR i.status = $1)
        ORDER BY i.discovered_at DESC LIMIT 300`,
      [status || null],
    );
  }

  async getItem(id: string) {
    const [row] = await this.ds.query(
      `SELECT i.id, i.url, i.title, i.status, i.ai_summary AS "aiSummary", i.triage_error AS "triageError",
              i.doc_hash AS "docHash", i.page_count AS "pageCount", LEFT(i.text_content, 30000) AS "textExcerpt",
              s.label AS "sourceLabel"
         FROM law_source_items i JOIN law_sources s ON s.id = i.source_id WHERE i.id=$1`,
      [id],
    );
    if (!row) throw new NotFoundException('Item not found');
    return row;
  }

  async getItemRaw(id: string): Promise<{ body: Buffer; contentType: string }> {
    const [row] = await this.ds.query(
      `SELECT raw_content, content_type FROM law_source_items WHERE id=$1`,
      [id],
    );
    if (!row?.raw_content) throw new NotFoundException('No stored document');
    return {
      body: row.raw_content,
      contentType: row.content_type || 'application/octet-stream',
    };
  }

  async listProposals(status?: string) {
    const rows = await this.ds.query(
      `SELECT p.id, p.change_type AS "changeType", p.status, p.state_codes AS "stateCodes", p.acts,
              to_char(p.effective_date,'YYYY-MM-DD') AS "effectiveDate", p.confidence::float AS confidence,
              p.title, p.summary, p.warnings, p.created_at AS "createdAt", p.reviewed_at AS "reviewedAt",
              i.url AS "sourceUrl", i.title AS "itemTitle", s.label AS "sourceLabel"
         FROM law_change_proposals p JOIN law_source_items i ON i.id = p.item_id
         JOIN law_sources s ON s.id = i.source_id
        WHERE ($1::text IS NULL OR p.status = $1)
        ORDER BY CASE p.status WHEN 'PENDING' THEN 0 WHEN 'NEEDS_READING' THEN 1 ELSE 2 END, p.created_at DESC
        LIMIT 300`,
      [status || null],
    );
    for (const r of rows)
      r.affected = await this.affectedCounts(r.stateCodes ?? []);
    return rows;
  }

  async getProposal(id: string) {
    const [p] = await this.ds.query(
      `SELECT p.id, p.item_id AS "itemId", p.change_type AS "changeType", p.status, p.state_codes AS "stateCodes",
              p.acts, to_char(p.effective_date,'YYYY-MM-DD') AS "effectiveDate", p.confidence::float AS confidence,
              p.title, p.summary, p.source_quote AS "sourceQuote", p.source_page AS "sourcePage",
              p.ai_payload AS "aiPayload", p.approved_payload AS "approvedPayload", p.warnings,
              p.review_note AS "reviewNote", p.reviewed_at AS "reviewedAt", p.applied_result AS "appliedResult",
              i.url AS "sourceUrl", i.title AS "itemTitle", i.ai_summary AS "itemSummary", s.label AS "sourceLabel"
         FROM law_change_proposals p JOIN law_source_items i ON i.id = p.item_id
         JOIN law_sources s ON s.id = i.source_id WHERE p.id=$1`,
      [id],
    );
    if (!p) throw new NotFoundException('Proposal not found');
    p.affected = await this.affectedCounts(p.stateCodes ?? []);
    p.diff = await this.buildDiff(p);
    return p;
  }

  /** What approval would change: current vs proposed rate per wage row, or the request text. */
  async buildDiff(p: {
    changeType: string;
    aiPayload: any;
    approvedPayload: any;
    effectiveDate: string | null;
    title: string;
    summary: string;
  }) {
    const payload = p.approvedPayload ?? p.aiPayload;
    if (!WAGE_CHANGE_TYPES.includes(p.changeType as LawChangeType)) {
      return {
        kind: 'CONTENT_CHANGE_REQUEST',
        target: CCR_TARGET[p.changeType] ?? 'RULE_REVIEW',
        description: payload?.description ?? p.summary,
      };
    }
    const rows: ProposedWageRow[] = Array.isArray(payload?.rows)
      ? payload.rows
      : [];
    const out: any[] = [];
    for (const r of rows) {
      const eff = r.effectiveFrom || p.effectiveDate;
      const [cur] = await this.ds.query(
        `SELECT monthly_wage::float AS "monthlyWage", daily_wage::float AS "dailyWage",
                to_char(effective_from,'YYYY-MM-DD') AS "effectiveFrom"
           FROM minimum_wages
          WHERE state_code=$1 AND skill_category=$2
            AND scheduled_employment IS NOT DISTINCT FROM CAST($3 AS text)
            AND LOWER(zone) IS NOT DISTINCT FROM LOWER(CAST($4 AS text))
            AND LOWER(occupation) IS NOT DISTINCT FROM LOWER(CAST($5 AS text))
            AND rate_type = $6 AND ($7::date IS NULL OR effective_from <= $7::date)
          ORDER BY effective_from DESC LIMIT 1`,
        [
          r.stateCode,
          r.skillCategory,
          r.scheduledEmployment ?? null,
          r.zone ?? null,
          r.occupation ?? null,
          r.rateType ?? 'UNSPECIFIED',
          eff ?? null,
        ],
      );
      out.push({
        ...r,
        effectiveFrom: eff,
        current: cur ?? null,
        change: cur
          ? Math.round((r.monthlyWage - cur.monthlyWage) * 100) / 100
          : null,
      });
    }
    return { kind: 'MINIMUM_WAGE', rows: out };
  }

  async approve(id: string, dto: ApproveProposalDto, user?: Actor) {
    const result = await this.ds.transaction(async (m) => {
      const [p] = await m.query(
        `SELECT p.*, to_char(p.effective_date,'YYYY-MM-DD') AS eff, i.url AS source_url
           FROM law_change_proposals p JOIN law_source_items i ON i.id = p.item_id
          WHERE p.id=$1 FOR UPDATE OF p`,
        [id],
      );
      if (!p) throw new NotFoundException('Proposal not found');
      if (!['PENDING', 'NEEDS_READING'].includes(p.status))
        throw new ConflictException(
          `Proposal is already ${p.status.toLowerCase()}`,
        );
      const effectiveDate = dto.effectiveDate ?? p.eff ?? null;
      const title = dto.title?.trim() || p.title;
      let approvedPayload: Record<string, unknown>;
      let applied: Record<string, unknown>;

      if (WAGE_CHANGE_TYPES.includes(p.change_type)) {
        const source: any[] = dto.wageRows ?? p.ai_payload?.rows ?? [];
        if (!source.length)
          throw new BadRequestException(
            'Add the wage rows to approve (read the source and enter them)',
          );
        const rows = source.map((r) => ({
          stateCode: String(r.stateCode).toUpperCase(),
          skillCategory: r.skillCategory,
          scheduledEmployment: r.scheduledEmployment ?? null,
          zone: r.zone ?? null,
          occupation: r.occupation ?? null,
          rateType: r.rateType ?? 'UNSPECIFIED',
          monthlyWage: Number(r.monthlyWage),
          dailyWage: r.dailyWage == null ? null : Number(r.dailyWage),
          effectiveFrom: r.effectiveFrom || effectiveDate,
        }));
        if (rows.some((r) => !r.effectiveFrom))
          throw new BadRequestException(
            'Every wage row needs an effective date',
          );
        const res = await this.minWages.insertRevisionRows(
          rows,
          {
            source: p.source_url,
            notes: `Law-change tracker proposal ${id}${dto.note ? ` — ${dto.note}` : ''}`,
          },
          m,
        );
        approvedPayload = { rows };
        applied = { minimumWageIds: res.inserted, skipped: res.skipped };
      } else {
        const description =
          dto.description?.trim() || p.ai_payload?.description || p.summary;
        if (!description)
          throw new BadRequestException('Describe the change to request');
        const [ccr] = await m.query(
          `INSERT INTO law_content_change_requests(proposal_id,target,change_type,state_codes,effective_date,
             title,description,source_url,created_by)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [
            id,
            CCR_TARGET[p.change_type] ?? 'RULE_REVIEW',
            p.change_type,
            p.state_codes,
            effectiveDate,
            title,
            description,
            p.source_url,
            actorId(user),
          ],
        );
        approvedPayload = { description };
        applied = { contentChangeRequestId: ccr.id };
      }
      await m.query(
        `UPDATE law_change_proposals SET status='APPROVED', approved_payload=$2, applied_result=$3,
           effective_date=$4, title=$5, reviewed_by=$6, reviewed_at=now(), review_note=$7, updated_at=now()
         WHERE id=$1`,
        [
          id,
          JSON.stringify(approvedPayload),
          JSON.stringify(applied),
          effectiveDate,
          title,
          actorId(user),
          dto.note ?? null,
        ],
      );
      return {
        applied,
        stateCodes: p.state_codes as string[],
        title,
        changeType: p.change_type as string,
        effectiveDate,
        sourceUrl: p.source_url as string,
      };
    });
    let notifiedCrms = 0;
    try {
      notifiedCrms = await this.notifyCrms(result);
      await this.ds.query(
        `UPDATE law_change_proposals SET applied_result = applied_result || jsonb_build_object('notifiedCrms', $2::int) WHERE id=$1`,
        [id, notifiedCrms],
      );
    } catch (e) {
      this.log.warn(
        `[law-tracker] CRM notification failed: ${(e as Error).message}`,
      );
    }
    return { ok: true, ...result.applied, notifiedCrms };
  }

  async reject(id: string, dto: RejectProposalDto, user?: Actor) {
    const rows = await this.ds.query(
      `UPDATE law_change_proposals SET status='REJECTED', reviewed_by=$2, reviewed_at=now(), review_note=$3, updated_at=now()
        WHERE id=$1 AND status IN ('PENDING','NEEDS_READING') RETURNING id`,
      [id, actorId(user), dto.note],
    );
    if (!affectedRows(rows))
      throw new ConflictException('Proposal not found or already decided');
    return { ok: true };
  }

  /** Email the CRMs of clients with an active branch in the affected states (all, for a central change). */
  async notifyCrms(c: {
    stateCodes: string[];
    title: string;
    changeType: string;
    effectiveDate: string | null;
    sourceUrl: string;
  }) {
    const rows: Array<{ email: string }> = await this.ds.query(
      `SELECT DISTINCT LOWER(u.email) AS email
         FROM clients cl
         JOIN client_branches b ON b.clientid = cl.id AND b.isdeleted = false AND b.isactive = true
         JOIN users u ON u.id = cl.assigned_crm_id
        WHERE cl.is_deleted = false AND COALESCE(cl.is_active, true) AND u.is_active = true
          AND u.deleted_at IS NULL AND u.email IS NOT NULL AND u.email <> ''
          AND (cardinality($1::text[]) = 0 OR UPPER(b.statecode) = ANY($1::text[]))`,
      [c.stateCodes ?? []],
    );
    const to = rows.map((r) => r.email);
    if (!to.length) return 0;
    const wage = WAGE_CHANGE_TYPES.includes(c.changeType as LawChangeType);
    const body = [
      `<p>An Admin approved a law change that affects your clients${c.stateCodes?.length ? ` in ${escapeHtml(c.stateCodes.join(', '))}` : ''}.</p>`,
      `<p><strong>${escapeHtml(c.title)}</strong>${c.effectiveDate ? ` — effective ${escapeHtml(c.effectiveDate)}` : ''}</p>`,
      wage
        ? '<p>New minimum-wage rates were added. Publish them for each client from the Minimum Wage applications screen before they apply.</p>'
        : '<p>The change is tracked as a content change request; registers or checklists will be updated by the StatCo team.</p>',
      `<p>Official source: <a href="${escapeHtml(c.sourceUrl)}">${escapeHtml(c.sourceUrl)}</a></p>`,
    ].join('');
    await this.email.sendNotificationMail(
      to,
      `Law change approved: ${c.title}`.slice(0, 200),
      'Law change approved',
      body,
      'LAW_CHANGE',
    );
    return to.length;
  }

  async listChangeRequests(status?: string) {
    return this.ds.query(
      `SELECT r.id, r.proposal_id AS "proposalId", r.target, r.change_type AS "changeType",
              r.state_codes AS "stateCodes", to_char(r.effective_date,'YYYY-MM-DD') AS "effectiveDate",
              r.title, r.description, r.source_url AS "sourceUrl", r.status,
              r.resolution_note AS "resolutionNote", r.created_at AS "createdAt", r.closed_at AS "closedAt"
         FROM law_content_change_requests r
        WHERE ($1::text IS NULL OR r.status = $1)
        ORDER BY CASE WHEN r.status IN ('OPEN','IN_PROGRESS') THEN 0 ELSE 1 END, r.created_at DESC LIMIT 300`,
      [status || null],
    );
  }

  async updateChangeRequest(id: string, dto: UpdateContentChangeRequestDto) {
    const rows = await this.ds.query(
      `UPDATE law_content_change_requests SET status=$2, resolution_note=COALESCE($3, resolution_note),
         closed_at = CASE WHEN $2 IN ('DONE','DROPPED') THEN now() ELSE NULL END, updated_at=now()
        WHERE id=$1 RETURNING id`,
      [id, dto.status, dto.resolutionNote ?? null],
    );
    if (!affectedRows(rows))
      throw new NotFoundException('Change request not found');
    return { ok: true };
  }
}

export { UnsafeUrlError };
