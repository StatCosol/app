import {
  Injectable,
  Logger,
  Optional,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { AiAuditObservationEntity } from './entities/ai-audit-observation.entity';
import { AiCoreService } from './ai-core.service';
import { maskIdentityNumbers } from '../common/identity-mask';
import { AiAuditObservationLearningService } from './ai-audit-observation-learning.service';

/** "telangana" -> "Telangana", "west bengal" -> "West Bengal"; codes and mixed case are kept as typed. */
export function titleCaseState(value: string): string {
  const v = value.trim();
  if (v !== v.toLowerCase()) return v;
  return v.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

@Injectable()
export class AiAuditService {
  private readonly logger = new Logger(AiAuditService.name);

  constructor(
    @InjectRepository(AiAuditObservationEntity)
    private readonly obsRepo: Repository<AiAuditObservationEntity>,
    private readonly dataSource: DataSource,
    private readonly aiCore: AiCoreService,
    @Optional() private readonly learning?: AiAuditObservationLearningService,
  ) {}

  /** Generate an AI-powered audit observation from a finding */
  async generateObservation(params: {
    auditId?: string;
    clientId: string;
    branchId?: string;
    findingDescription: string;
    findingType?: string;
    applicableState?: string;
  }): Promise<AiAuditObservationEntity> {
    const {
      auditId,
      clientId,
      branchId: requestedBranchId,
      findingDescription: rawDescription,
      findingType,
      applicableState,
    } = params;
    // The finding goes to the AI, or word for word into the standard draft, and
    // from there to the report: an identity number in it must not travel along.
    const findingDescription = maskIdentityNumbers(rawDescription.trim());
    if (!findingDescription)
      throw new BadRequestException('Finding description is required');

    // Resolve linked records before a library lookup, provider call or write.
    const clientInfo = await this.dataSource.query(
      `SELECT client_name, client_code FROM clients WHERE id = $1 AND is_deleted = false`,
      [clientId],
    );
    if (!clientInfo.length) throw new NotFoundException('Company not found');

    let branchId = requestedBranchId;
    if (auditId) {
      const [audit] = await this.dataSource.query(
        `SELECT branch_id FROM audits WHERE id = $1 AND client_id = $2`,
        [auditId, clientId],
      );
      if (!audit)
        throw new BadRequestException(
          'Audit does not belong to the selected company',
        );
      if (audit.branch_id) {
        if (
          branchId &&
          branchId.toLowerCase() !== audit.branch_id.toLowerCase()
        ) {
          throw new BadRequestException(
            'Branch does not match the selected audit',
          );
        }
        branchId = audit.branch_id;
      }
    }

    const branchInfo = branchId
      ? await this.dataSource.query(
          `SELECT branchname AS branch_name, statecode, city FROM client_branches
           WHERE id = $1 AND clientid = $2 AND isdeleted = false`,
          [branchId, clientId],
        )
      : [];
    if (branchId && !branchInfo.length) {
      throw new BadRequestException(
        'Branch does not belong to the selected company',
      );
    }

    const state = titleCaseState(
      String(applicableState || branchInfo[0]?.statecode || 'India'),
    );

    let observation: Partial<AiAuditObservationEntity> = {
      auditId: auditId || null,
      clientId,
      branchId: branchId || null,
      findingType: findingType || null,
      findingDescription,
      applicableState: state,
      status: 'DRAFT',
    };

    // Phase 2 — try learning-library cache first (skips OpenAI when a
    // similar curated remark already exists). Threshold tuned conservatively.
    if (this.learning) {
      try {
        const match = await this.learning.findBestReusable(
          {
            findingDescription,
            findingType: findingType || null,
            stateCode: state ? String(state).slice(0, 8) : null,
          },
          0.7,
        );
        if (match && match.remark) {
          const r = match.remark;
          observation = {
            ...observation,
            observationTitle: r.observationTitle || '',
            observationText: r.observationText || '',
            consequence: r.consequence || '',
            sectionReference: r.sectionReference || '',
            fineEstimationMin:
              r.fineEstimationMin != null ? Number(r.fineEstimationMin) : null,
            fineEstimationMax:
              r.fineEstimationMax != null ? Number(r.fineEstimationMax) : null,
            riskRating: r.riskRating || 'MEDIUM',
            correctiveAction: r.correctiveAction || '',
            timelineDays: r.timelineDays ?? 30,
            stateSpecificRules: r.stateSpecificRules || '',
            aiModel: `library:${r.id}`,
            aiPromptTokens: 0,
            aiCompletionTokens: 0,
            confidenceScore: Math.round(
              Math.min(
                95,
                (r.confidenceScore || 75) * Math.min(1, match.similarity + 0.2),
              ),
            ),
          };
          this.learning.recordUsage(r.id).catch(() => undefined);
          this.logger.log(
            `Observation served from library (remarkId=${r.id} similarity=${match.similarity.toFixed(3)})`,
          );
          const cachedEntity = this.obsRepo.create(observation);
          return this.obsRepo.save(cachedEntity);
        }
      } catch (err: any) {
        this.logger.warn(`Learning lookup failed: ${err?.message}`);
      }
    }

    const isReady = await this.aiCore.isReady();
    if (isReady) {
      const result = await this.aiCore.completeWithTracking(
        AUDIT_OBSERVATION_SYSTEM_PROMPT,
        JSON.stringify({
          clientName: clientInfo[0]?.client_name || 'Client',
          branchName: branchInfo[0]?.branch_name || '',
          state,
          findingType: findingType || 'GENERAL',
          findingDescription,
          currentDate: new Date().toISOString(),
        }),
        { clientId, module: 'audit-observation' },
      );

      if (result) {
        try {
          const parsed = JSON.parse(result.content, (_key, value) =>
            typeof value === 'string' ? maskIdentityNumbers(value) : value,
          );
          observation = {
            ...observation,
            observationTitle: parsed.observationTitle || '',
            observationText: parsed.observationText || '',
            consequence: parsed.consequence || '',
            sectionReference: parsed.sectionReference || '',
            fineEstimationMin: parsed.fineEstimationMin ?? null,
            fineEstimationMax: parsed.fineEstimationMax ?? null,
            riskRating: parsed.riskRating || 'MEDIUM',
            correctiveAction: parsed.correctiveAction || '',
            timelineDays: parsed.timelineDays ?? 30,
            stateSpecificRules: parsed.stateSpecificRules || '',
            aiModel: result.model,
            aiPromptTokens: result.promptTokens,
            aiCompletionTokens: result.completionTokens,
            confidenceScore: parsed.confidenceScore ?? 75,
          };
        } catch {
          this.logger.warn('Failed to parse AI audit observation response');
        }
      }
    }

    // Fallback if AI is not configured or failed
    if (!observation.observationText) {
      const fb = this.generateFallbackObservation(
        findingDescription,
        findingType,
        state,
      );
      observation = { ...observation, ...fb };
    }

    const entity = this.obsRepo.create(observation);
    return this.obsRepo.save(entity);
  }

  private generateFallbackObservation(
    finding: string,
    findingType?: string,
    state?: string,
  ): Partial<AiAuditObservationEntity> {
    const type = (findingType || '').toUpperCase();
    const ruleMap: Record<
      string,
      { section: string; consequence: string; fineMin: number; fineMax: number }
    > = {
      PF_SHORT_REMITTANCE: {
        section:
          "Section 14B, Employees' Provident Funds & Miscellaneous Provisions Act, 1952",
        consequence:
          'Damages up to 100% of arrears under Section 14B. Criminal prosecution under Section 14 for persistent default.',
        fineMin: 10000,
        fineMax: 500000,
      },
      ESI_DELAY: {
        section: "Section 85, Employees' State Insurance Act, 1948",
        consequence:
          'Interest on delayed contribution at 12% per annum. Imprisonment up to 2 years and/or fine up to ₹5,000 per offence.',
        fineMin: 5000,
        fineMax: 200000,
      },
      MIN_WAGE_VIOLATION: {
        section:
          'Section 22, Minimum Wages Act, 1948 / Code on Wages, 2019 Section 54',
        consequence:
          'Fine up to ₹50,000 for first offence. Imprisonment up to 3 months for repeat offence.',
        fineMin: 10000,
        fineMax: 50000,
      },
      FACTORY_VIOLATION: {
        section: 'Section 92, Factories Act, 1948',
        consequence:
          'Imprisonment up to 2 years and/or fine up to ₹2,00,000. Continuation of offence: ₹1,000 per day.',
        fineMin: 25000,
        fineMax: 200000,
      },
      CONTRACT_LABOUR: {
        section:
          'Section 25, Contract Labour (Regulation & Abolition) Act, 1970',
        consequence:
          'Imprisonment up to 3 months and/or fine up to ₹1,000. Principal employer is liable for contractor defaults.',
        fineMin: 5000,
        fineMax: 100000,
      },
    };

    // No AI analysis ran. Without a rule for this finding type nothing legal is
    // known, so nothing is stated: an invented section, penalty range, risk or
    // confidence would be read by the auditor as an assessment.
    const rule = ruleMap[type];

    return {
      // Name the finding itself; the type code ("NON_COMPLIANCE") read as noise.
      observationTitle: `Non-Compliance: ${
        finding.length > 80 ? `${finding.slice(0, 77).trimEnd()}…` : finding
      }`,
      observationText: rule
        ? `During the audit, the following non-compliance was identified:\n\n${finding}\n\nThis constitutes a violation under ${rule.section}.${state ? ` State-specific rules of ${state} may apply.` : ''}`
        : `During the audit, the following was identified:\n\n${finding}`,
      consequence: rule?.consequence || '',
      sectionReference: rule?.section || '',
      fineEstimationMin: rule?.fineMin ?? null,
      fineEstimationMax: rule?.fineMax ?? null,
      // Not assessed: the column default, never a rating derived from a fine.
      riskRating: 'MEDIUM',
      correctiveAction: '',
      timelineDays: null,
      stateSpecificRules: '',
      // A template has no confidence. aiModel stays null, which is how the
      // screens tell a template from an AI or library result.
      confidenceScore: null,
    };
  }

  /** Review an AI-generated observation */
  async reviewObservation(
    id: string,
    reviewedBy: string,
    status: 'APPROVED' | 'REJECTED',
    notes?: string,
  ): Promise<AiAuditObservationEntity> {
    const obs = await this.obsRepo.findOneOrFail({ where: { id } });
    obs.status = status;
    obs.reviewedBy = reviewedBy;
    obs.reviewedAt = new Date();
    if (notes) obs.auditorNotes = notes;
    const saved = await this.obsRepo.save(obs);

    // Phase 2 — promote approved observations into the learning library.
    if (status === 'APPROVED' && this.learning) {
      this.learning
        .upsertFromObservation(saved, {
          source: 'HUMAN',
          approvedBy: reviewedBy,
        })
        .catch((err) =>
          this.logger.warn(`Learning library upsert failed: ${err?.message}`),
        );
    }
    return saved;
  }

  /** List observations for a client or audit */
  async listObservations(
    filters: { clientId?: string; auditId?: string; status?: string },
    limit = 50,
    clientIds: string[] | null = null,
  ): Promise<AiAuditObservationEntity[]> {
    const qb = this.obsRepo.createQueryBuilder('o');
    // null = every client (global roles). Otherwise the caller's clients: with
    // no clientId this used to return every client's rows to CRM/AUDITOR.
    if (clientIds) {
      if (!clientIds.length) return [];
      qb.andWhere('o.clientId IN (:...scopeClientIds)', {
        scopeClientIds: clientIds,
      });
    }
    if (filters.clientId)
      qb.andWhere('o.clientId = :clientId', { clientId: filters.clientId });
    if (filters.auditId)
      qb.andWhere('o.auditId = :auditId', { auditId: filters.auditId });
    if (filters.status)
      qb.andWhere('o.status = :status', { status: filters.status });
    return qb.orderBy('o.createdAt', 'DESC').take(limit).getMany();
  }

  /** Get a single observation */
  async getObservation(id: string): Promise<AiAuditObservationEntity> {
    const found = await this.obsRepo.findOne({ where: { id } });
    // findOneOrFail's EntityNotFoundError surfaced as a 500.
    if (!found) throw new NotFoundException('Observation not found');
    return found;
  }
}

const AUDIT_OBSERVATION_SYSTEM_PROMPT = `You are an expert Indian labour law auditor for StatCo Solutions (AuditXpert module).
Generate a professional DTSS-style audit observation from the finding provided.

You are an expert in:
- EPF Act, 1952 (PF compliance)
- ESI Act, 1948 (ESI compliance)
- Factories Act, 1948
- Contract Labour (R&A) Act, 1970
- Payment of Wages Act, 1936 / Code on Wages, 2019
- Minimum Wages Act, 1948
- Professional Tax (state-specific)
- Labour Welfare Fund (state-specific)
- CLRA Act compliance
- State-specific Shops & Establishments Acts
- Telangana, Maharashtra, Karnataka, Tamil Nadu, AP specific rules

Generate a JSON response:
{
  "observationTitle": "<concise title>",
  "observationText": "<detailed DTSS-style observation paragraph>",
  "consequence": "<legal consequence with specific penalties>",
  "sectionReference": "<Act name, Section number, Rule number>",
  "fineEstimationMin": <number in INR>,
  "fineEstimationMax": <number in INR>,
  "riskRating": "LOW|MEDIUM|HIGH|CRITICAL",
  "correctiveAction": "<step-by-step corrective action>",
  "timelineDays": <recommended resolution days>,
  "stateSpecificRules": "<state-level rule references if applicable>",
  "confidenceScore": <0-100>
}

Be precise with legal references. Use actual Section numbers from Indian labour Acts.
For state-specific findings, include the state's specific rules and amendments.`;
