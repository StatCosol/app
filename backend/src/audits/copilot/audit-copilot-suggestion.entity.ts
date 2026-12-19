import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export type CopilotKind = 'CHECKLIST' | 'OBSERVATION' | 'SUMMARY';
/**
 * PENDING until the auditor decides. SUPERSEDED = replaced by a newer run
 * before any decision; it is not a rejection and is left out of the rate.
 */
export type CopilotOutcome =
  | 'PENDING'
  | 'ACCEPTED'
  | 'EDITED'
  | 'REJECTED'
  | 'SUPERSEDED';

/**
 * One AI co-pilot suggestion and what the auditor did with it. A row here is
 * quality tracking only — it is never the audit's answer. The answer is
 * written to the checklist/observation/report by the auditor's acceptance.
 */
@Entity('audit_copilot_suggestions')
@Index('idx_audit_copilot_scope', ['auditId', 'kind', 'outcome'])
export class AuditCopilotSuggestionEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'audit_id', type: 'uuid' })
  auditId: string;

  @Column({ name: 'item_id', type: 'uuid', nullable: true })
  itemId: string | null;

  @Column({ type: 'varchar', length: 20 })
  kind: CopilotKind;

  /** CHECKLIST: COMPLIED | NON_COMPLIED | NOT_APPLICABLE | NEEDS_EVIDENCE. */
  @Column({ type: 'varchar', length: 30, nullable: true })
  verdict: string | null;

  @Column({ type: 'jsonb' })
  suggestion: Record<string, unknown>;

  /** Provider model id, `rules`, or `remark-master`. */
  @Column({ type: 'varchar', length: 120 })
  model: string;

  /** RULES | AI | REMARK_MASTER | LIBRARY */
  @Column({ type: 'varchar', length: 30 })
  source: string;

  @Column({ name: 'evidence_revision', type: 'int', nullable: true })
  evidenceRevision: number | null;

  @Column({ type: 'varchar', length: 20, default: 'PENDING' })
  outcome: CopilotOutcome;

  @Column({ name: 'final', type: 'jsonb', nullable: true })
  final: Record<string, unknown> | null;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt: Date | null;
}

export const AUDIT_COPILOT_SUGGESTIONS_DDL = [
  `CREATE TABLE IF NOT EXISTS audit_copilot_suggestions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    audit_id uuid NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
    item_id uuid REFERENCES audit_checklist_items(id) ON DELETE SET NULL,
    kind varchar(20) NOT NULL CHECK (kind IN ('CHECKLIST','OBSERVATION','SUMMARY')),
    verdict varchar(30),
    suggestion jsonb NOT NULL,
    model varchar(120) NOT NULL,
    source varchar(30) NOT NULL,
    evidence_revision integer,
    outcome varchar(20) NOT NULL DEFAULT 'PENDING'
      CHECK (outcome IN ('PENDING','ACCEPTED','EDITED','REJECTED','SUPERSEDED')),
    final jsonb,
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    decided_by uuid REFERENCES users(id),
    decided_at timestamptz
  )`,
  `CREATE INDEX IF NOT EXISTS idx_audit_copilot_scope ON audit_copilot_suggestions(audit_id, kind, outcome)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_copilot_decided ON audit_copilot_suggestions(decided_at) WHERE decided_at IS NOT NULL`,
];
