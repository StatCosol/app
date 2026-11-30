import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ReqUser } from '../access/access-scope.service';
import { OperationalScopeService } from '../access/operational-scope.service';
import { AiCoreService } from '../ai/ai-core.service';
import { operationalDate } from '../common/operational-date';
import {
  BacktestReport,
  Prediction,
  computePredictions,
  runBacktest,
} from './predictive-risk.engine';
import { QueryFn, contractorKey } from './predictive-risk.features';
import {
  Reason,
  RecommendedAction,
  RiskBand,
  SubjectType,
  nextMonth,
} from './predictive-risk.model';

export interface AtRiskItem {
  id: string;
  subjectType: SubjectType;
  clientId: string;
  clientName: string | null;
  branchId: string;
  branchName: string | null;
  contractorUserId: string | null;
  contractorName: string | null;
  asOfDate: string;
  targetMonth: string;
  score: number;
  probability: number;
  band: RiskBand;
  calibrated: boolean;
  limitedHistory: boolean;
  reasons: Reason[];
  actions: (RecommendedAction & { taskId: string | null })[];
  summary: string;
}

export const PREDICTIVE_TASK_MODULE = 'PREDICTIVE_RISK';
/** Predictions older than this are not shown: the daily job has stopped. */
const FRESH_DAYS = 7;
/** Daily cap on AI sentences (cost control); everything else keeps the plain sentence. */
const AI_SUMMARY_LIMIT = 20;

const BANDS: RiskBand[] = ['LOW', 'MEDIUM', 'HIGH'];

@Injectable()
export class PredictiveRiskService {
  private readonly logger = new Logger(PredictiveRiskService.name);

  constructor(
    private readonly ds: DataSource,
    private readonly scope: OperationalScopeService,
    private readonly aiCore: AiCoreService,
  ) {}

  /** Naive timestamp columns hold UTC; the IST date casts need a UTC session. */
  private async withUtcSession<T>(fn: (q: QueryFn) => Promise<T>): Promise<T> {
    const qr = this.ds.createQueryRunner();
    await qr.connect();
    try {
      await qr.query(`SET TIME ZONE 'UTC'`);
      return await fn((sql, params) => qr.query(sql, params));
    } finally {
      await qr.query('RESET TIME ZONE').catch(() => undefined);
      await qr.release();
    }
  }

  private async tableReady(): Promise<boolean> {
    const rows: { r: string | null }[] = await this.ds.query(
      `SELECT to_regclass('public.predictive_risk_predictions') AS r`,
    );
    return !!rows[0]?.r;
  }

  /** Compute and store today's predictions (IST). Idempotent per day. */
  async runDaily(
    asOf = operationalDate(),
  ): Promise<{ asOf: string; targetMonth: string; stored: number }> {
    if (!(await this.tableReady())) {
      this.logger.warn(
        'predictive_risk_predictions missing; apply migration 20261201_predictive_risk.sql',
      );
      return { asOf, targetMonth: nextMonth(asOf), stored: 0 };
    }
    const { predictions, calibration, targetMonth } = await this.withUtcSession(
      (q) => computePredictions(q, asOf),
    );
    const aiSentences = await this.aiSentences(predictions);
    let stored = 0;
    for (const p of predictions) {
      const key =
        p.subjectType === 'BRANCH'
          ? p.branchId
          : contractorKey(p.branchId, p.contractorUserId as string);
      await this.ds.query(
        `INSERT INTO predictive_risk_predictions
           (subject_type, subject_key, client_id, branch_id, contractor_user_id, as_of_date, target_month,
            score, probability, band, calibrated, limited_history, reasons, actions, features,
            summary, ai_summary, model_version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15::jsonb,$16,$17,$18)
         ON CONFLICT (subject_key, as_of_date) DO UPDATE SET
           target_month = EXCLUDED.target_month, score = EXCLUDED.score,
           probability = EXCLUDED.probability, band = EXCLUDED.band,
           calibrated = EXCLUDED.calibrated, limited_history = EXCLUDED.limited_history,
           reasons = EXCLUDED.reasons, actions = EXCLUDED.actions, features = EXCLUDED.features,
           summary = EXCLUDED.summary,
           ai_summary = COALESCE(EXCLUDED.ai_summary, predictive_risk_predictions.ai_summary),
           model_version = EXCLUDED.model_version, updated_at = now()`,
        [
          p.subjectType,
          key,
          p.clientId,
          p.branchId,
          p.contractorUserId,
          p.asOfDate,
          p.targetMonth,
          p.score,
          p.probability,
          p.band,
          p.calibrated,
          p.limitedHistory,
          JSON.stringify(p.reasons),
          JSON.stringify(p.actions),
          JSON.stringify(p.features),
          p.summary,
          aiSentences.get(p) ?? null,
          p.modelVersion,
        ],
      );
      stored++;
    }
    await this.ds.query(
      `INSERT INTO predictive_risk_runs (as_of_date, target_month, model_version, predictions, calibration)
       VALUES ($1,$2,$3,$4,$5::jsonb)
       ON CONFLICT (as_of_date) DO UPDATE SET target_month = EXCLUDED.target_month,
         model_version = EXCLUDED.model_version, predictions = EXCLUDED.predictions,
         calibration = EXCLUDED.calibration, updated_at = now()`,
      [
        asOf,
        targetMonth,
        predictions[0]?.modelVersion ?? 'prisk-v1',
        stored,
        JSON.stringify(calibration),
      ],
    );
    return { asOf, targetMonth, stored };
  }

  /**
   * Optional AI step: one friendly sentence per HIGH/MEDIUM subject, written
   * only from the computed reasons/actions. AI off, failing or returning junk
   * leaves the deterministic sentence in place.
   */
  async aiSentences(
    predictions: Prediction[],
  ): Promise<Map<Prediction, string>> {
    const out = new Map<Prediction, string>();
    const candidates = predictions
      .filter((p) => p.band !== 'LOW')
      .sort((a, b) => b.probability - a.probability)
      .slice(0, AI_SUMMARY_LIMIT);
    if (!candidates.length) return out;
    let ready = false;
    try {
      ready = await this.aiCore.isReady();
    } catch {
      ready = false;
    }
    if (!ready) return out;
    const system =
      'You rewrite compliance risk explanations for busy managers. Use ONLY the facts given. ' +
      'Reply as JSON {"sentence": "..."}: one friendly sentence, at most 40 words, no new numbers, ' +
      'no guarantees, mention the first recommended action.';
    for (const p of candidates) {
      try {
        const subject =
          p.subjectType === 'BRANCH'
            ? p.branchName
            : `${p.contractorName} at ${p.branchName}`;
        const res = await this.aiCore.completeWithTracking(
          system,
          JSON.stringify({
            subject,
            month: p.targetMonth,
            likelihood: p.band,
            reasons: p.reasons.map((r) => r.text),
            actions: p.actions.map((a) => a.text),
          }),
          { clientId: p.clientId, module: 'PREDICTIVE_RISK' },
        );
        if (!res) continue;
        const sentence = String(JSON.parse(res.content)?.sentence ?? '').trim();
        if (sentence && sentence.length <= 320 && !/[\r\n]/.test(sentence))
          out.set(p, sentence);
      } catch (err) {
        this.logger.warn(
          `AI sentence skipped for ${p.branchId}: ${(err as Error).message}`,
        );
      }
    }
    return out;
  }

  /** Scoped "at risk next month" list for dashboards. */
  async listAtRisk(
    user: ReqUser,
    q: {
      clientId?: string;
      bands?: RiskBand[];
      subjectType?: SubjectType;
      limit?: number;
    },
  ): Promise<{
    asOfDate: string | null;
    targetMonth: string | null;
    items: AtRiskItem[];
  }> {
    const scope = await this.scope.resolve(user, q.clientId);
    if (!(await this.tableReady()))
      return { asOfDate: null, targetMonth: null, items: [] };
    const params: unknown[] = [];
    const where: string[] = [`p.as_of_date >= ($1::date - ${FRESH_DAYS})`];
    params.push(operationalDate());
    const push = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    if (scope.level === 'clients')
      where.push(`p.client_id = ANY(${push(scope.clientIds ?? [])}::uuid[])`);
    if (scope.level === 'client' || scope.level === 'branches')
      where.push(`p.client_id = ${push(scope.clientId)}::uuid`);
    if (scope.level === 'branches')
      where.push(`p.branch_id = ANY(${push(scope.branchIds ?? [])}::uuid[])`);
    if (q.clientId) where.push(`p.client_id = ${push(q.clientId)}::uuid`);
    if (q.subjectType) where.push(`p.subject_type = ${push(q.subjectType)}`);
    const bands = q.bands?.length
      ? q.bands
      : (['HIGH', 'MEDIUM'] as RiskBand[]);
    const limit = Math.min(Math.max(q.limit ?? 20, 1), 100);
    const rows: any[] = await this.ds.query(
      `WITH latest AS (
         SELECT DISTINCT ON (p.subject_key) p.*
           FROM predictive_risk_predictions p
          WHERE ${where.join(' AND ')}
          ORDER BY p.subject_key, p.as_of_date DESC)
       SELECT l.id, l.subject_type, l.client_id::text AS client_id, c.client_name,
              l.branch_id::text AS branch_id, b.branchname AS branch_name,
              l.contractor_user_id::text AS contractor_user_id, u.name AS contractor_name,
              to_char(l.as_of_date, 'YYYY-MM-DD') AS as_of_date, l.target_month,
              l.score, l.probability::float AS probability, l.band, l.calibrated, l.limited_history,
              l.reasons, l.actions, COALESCE(l.ai_summary, l.summary) AS summary, l.subject_key
         FROM latest l
         JOIN client_branches b ON b.id = l.branch_id AND b.isdeleted = false
         JOIN clients c ON c.id = l.client_id AND c.is_deleted = false
         LEFT JOIN users u ON u.id = l.contractor_user_id
        WHERE l.band = ANY(${push(bands)}::text[])
        ORDER BY CASE l.band WHEN 'HIGH' THEN 0 WHEN 'MEDIUM' THEN 1 ELSE 2 END,
                 l.probability DESC, l.score DESC, l.subject_key
        LIMIT ${push(limit)}::int`,
      params,
    );
    const tasks = await this.openTasksFor(rows);
    const items: AtRiskItem[] = rows.map((r) => ({
      id: r.id,
      subjectType: r.subject_type,
      clientId: r.client_id,
      clientName: r.client_name ?? null,
      branchId: r.branch_id,
      branchName: r.branch_name ?? null,
      contractorUserId: r.contractor_user_id ?? null,
      contractorName: r.contractor_name ?? null,
      asOfDate: r.as_of_date,
      targetMonth: r.target_month,
      score: Number(r.score),
      probability: Number(r.probability),
      band: r.band,
      calibrated: !!r.calibrated,
      limitedHistory: !!r.limited_history,
      reasons: r.reasons ?? [],
      actions: ((r.actions ?? []) as RecommendedAction[]).map((a) => ({
        ...a,
        taskId:
          tasks.get(taskSourceKey(r.subject_key, r.target_month, a.key)) ??
          null,
      })),
      summary: r.summary ?? '',
    }));
    return {
      asOfDate: items[0]?.asOfDate ?? null,
      targetMonth: items[0]?.targetMonth ?? null,
      items,
    };
  }

  private async openTasksFor(rows: any[]): Promise<Map<string, string>> {
    const keys = rows.flatMap((r) =>
      ((r.actions ?? []) as RecommendedAction[]).map((a) =>
        taskSourceKey(r.subject_key, r.target_month, a.key),
      ),
    );
    if (!keys.length) return new Map();
    const found: { id: string; source_key: string }[] = await this.ds.query(
      `SELECT id::text, source_key FROM sla_tasks
        WHERE module = $1 AND source_key = ANY($2::text[]) AND deleted_at IS NULL`,
      [PREDICTIVE_TASK_MODULE, keys],
    );
    return new Map(found.map((t) => [t.source_key, t.id]));
  }

  /** One-click task from a recommended action. Re-clicking returns the same task. */
  async createTask(
    user: ReqUser,
    predictionId: string,
    actionKey: string,
  ): Promise<{ created: boolean; taskId: string }> {
    if (!(await this.tableReady()))
      throw new NotFoundException('Prediction not found');
    const rows: any[] = await this.ds.query(
      `SELECT p.id, p.subject_type, p.subject_key, p.client_id::text AS client_id,
              p.branch_id::text AS branch_id, p.target_month, p.band, p.actions,
              b.branchname AS branch_name, u.name AS contractor_name
         FROM predictive_risk_predictions p
         JOIN client_branches b ON b.id = p.branch_id
         LEFT JOIN users u ON u.id = p.contractor_user_id
        WHERE p.id = $1`,
      [predictionId],
    );
    const row = rows[0];
    if (!row) throw new NotFoundException('Prediction not found');
    await this.scope.assertRecord(user, {
      clientId: row.client_id,
      branchId: row.branch_id,
    });
    const action = ((row.actions ?? []) as RecommendedAction[]).find(
      (a) => a.key === actionKey,
    );
    if (!action)
      throw new BadRequestException(
        'That action is not part of this prediction',
      );
    const sourceKey = taskSourceKey(
      row.subject_key,
      row.target_month,
      action.key,
    );
    return this.ds.transaction(async (m) => {
      // Serialise concurrent clicks on the same action.
      await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [sourceKey]);
      const existing: { id: string }[] = await m.query(
        `SELECT id::text FROM sla_tasks
          WHERE module = $1 AND source_key = $2 AND deleted_at IS NULL
          ORDER BY created_at DESC LIMIT 1`,
        [PREDICTIVE_TASK_MODULE, sourceKey],
      );
      if (existing[0]) return { created: false, taskId: existing[0].id };
      const subject =
        row.subject_type === 'CONTRACTOR'
          ? `${row.contractor_name ?? 'Contractor'} @ ${row.branch_name ?? 'branch'}`
          : (row.branch_name ?? 'Branch');
      const inserted: { id: string }[] = await m.query(
        `INSERT INTO sla_tasks (client_id, branch_id, module, entity_id, source_key, title, priority, due_date, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'OPEN') RETURNING id::text`,
        [
          row.client_id,
          row.branch_id,
          PREDICTIVE_TASK_MODULE,
          row.id,
          sourceKey,
          `[At risk ${row.target_month}] ${subject}: ${action.text}`.slice(
            0,
            500,
          ),
          action.priority,
          action.dueDate,
        ],
      );
      return { created: true, taskId: inserted[0].id };
    });
  }

  /**
   * Read API for other modules (e.g. AI monthly reports). Returns the latest
   * stored predictions for one client and target month. It does NOT check the
   * caller's scope — callers must already have authorised access to `clientId`.
   */
  async getPredictionsForMonthlyReport(
    clientId: string,
    targetMonth?: string,
  ): Promise<AtRiskItem[]> {
    if (!(await this.tableReady())) return [];
    const month = targetMonth ?? nextMonth(operationalDate());
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
      throw new BadRequestException('targetMonth must be YYYY-MM');
    const rows: any[] = await this.ds.query(
      `SELECT DISTINCT ON (p.subject_key) p.id, p.subject_type, p.client_id::text AS client_id,
              c.client_name, p.branch_id::text AS branch_id, b.branchname AS branch_name,
              p.contractor_user_id::text AS contractor_user_id, u.name AS contractor_name,
              to_char(p.as_of_date, 'YYYY-MM-DD') AS as_of_date, p.target_month, p.score,
              p.probability::float AS probability, p.band, p.calibrated, p.limited_history,
              p.reasons, p.actions, COALESCE(p.ai_summary, p.summary) AS summary
         FROM predictive_risk_predictions p
         JOIN client_branches b ON b.id = p.branch_id AND b.isdeleted = false
         JOIN clients c ON c.id = p.client_id
         LEFT JOIN users u ON u.id = p.contractor_user_id
        WHERE p.client_id = $1 AND p.target_month = $2
        ORDER BY p.subject_key, p.as_of_date DESC`,
      [clientId, month],
    );
    return rows
      .map((r) => ({
        id: r.id,
        subjectType: r.subject_type,
        clientId: r.client_id,
        clientName: r.client_name ?? null,
        branchId: r.branch_id,
        branchName: r.branch_name ?? null,
        contractorUserId: r.contractor_user_id ?? null,
        contractorName: r.contractor_name ?? null,
        asOfDate: r.as_of_date,
        targetMonth: r.target_month,
        score: Number(r.score),
        probability: Number(r.probability),
        band: r.band as RiskBand,
        calibrated: !!r.calibrated,
        limitedHistory: !!r.limited_history,
        reasons: r.reasons ?? [],
        actions: (r.actions ?? []).map((a: RecommendedAction) => ({
          ...a,
          taskId: null,
        })),
        summary: r.summary ?? '',
      }))
      .sort(
        (a, b) =>
          BANDS.indexOf(b.band) - BANDS.indexOf(a.band) ||
          b.probability - a.probability,
      );
  }

  async backtest(months = 6): Promise<BacktestReport> {
    return this.withUtcSession((q) =>
      runBacktest(q, { months, today: operationalDate() }),
    );
  }
}

export function taskSourceKey(
  subjectKey: string,
  targetMonth: string,
  actionKey: string,
): string {
  return `PRISK:${subjectKey}:${targetMonth}:${actionKey}`;
}
