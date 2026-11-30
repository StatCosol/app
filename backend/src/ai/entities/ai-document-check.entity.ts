import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { AiRequestEntity } from './ai-request.entity';

export type DocCheckResult = 'PASS' | 'WARN' | 'FAIL' | 'PENDING';
export type DocCheckSource = 'CONTRACTOR' | 'BRANCH';

@Entity({ name: 'ai_document_checks' })
export class AiDocumentCheckEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'document_id', type: 'uuid', nullable: true })
  documentId: string | null;

  @Column({ name: 'client_id', type: 'uuid', nullable: true })
  clientId: string | null;

  @Column({ name: 'branch_id', type: 'uuid', nullable: true })
  branchId: string | null;

  @Column({
    name: 'document_type',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  documentType: string | null;

  @Column({
    name: 'document_name',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  documentName: string | null;

  @Column({ type: 'jsonb', default: '[]' })
  issues: any[];

  @Column({ type: 'varchar', length: 20, default: 'PENDING' })
  result: DocCheckResult;

  @Column({ name: 'suggested_fix', type: 'jsonb', default: '[]' })
  suggestedFix: any[];

  /** CONTRACTOR (contractor_documents) | BRANCH (branch_documents). */
  @Column({ type: 'varchar', length: 20, default: 'CONTRACTOR' })
  source: DocCheckSource;

  /** What the AI read from the file; null when the file was not read. */
  @Column({ name: 'extracted_fields', type: 'jsonb', nullable: true })
  extractedFields: Record<string, unknown> | null;

  /** TEXT | OCR | VISION | NONE — how the file content reached the model. */
  @Column({
    name: 'extraction_mode',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  extractionMode: string | null;

  /** One-line plain summary for people ("Form VI licence ..., valid to ..."). */
  @Column({ type: 'text', nullable: true })
  summary: string | null;

  /** Lets a pre-upload check be attached to the document once it is saved. */
  @Column({ name: 'file_sha256', type: 'varchar', length: 64, nullable: true })
  fileSha256: string | null;

  @Column({ name: 'ai_model', type: 'varchar', length: 100, nullable: true })
  aiModel: string | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @Column({ name: 'ai_request_id', type: 'uuid', nullable: true })
  aiRequestId: string | null;

  @ManyToOne(() => AiRequestEntity, { eager: false, nullable: true })
  @JoinColumn({ name: 'ai_request_id' })
  aiRequest?: AiRequestEntity | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
