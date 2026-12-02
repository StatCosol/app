import {
  Injectable,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { createHash } from 'crypto';
import { ReqUser } from '../access/access-scope.service';
import { InvoicePaymentsService } from '../accounts-billing/services/invoice-payments.service';
import { AssistantActions, ActionActor } from './assistant-actions';
import { PostgresActionStore } from './assistant-action-store';
import { InvoicePaymentAction } from './invoice-payment-action';

@Injectable()
export class AssistantWorkflowsService {
  private readonly engine: AssistantActions<import('typeorm').EntityManager>;
  constructor(
    private readonly db: DataSource,
    payments: InvoicePaymentsService,
    private readonly config: ConfigService,
  ) {
    this.engine = new AssistantActions(new PostgresActionStore(db), [
      new InvoicePaymentAction(payments),
    ]);
  }
  available(user: ReqUser): boolean {
    return (
      this.config.get('ASK_STATCO_ACTIONS_ENABLED') === 'true' &&
      this.config.get('ASK_STATCO_DISABLED') !== 'true' &&
      ['ADMIN', 'ACCOUNTS'].includes(user.roleCode)
    );
  }
  private actor(user: ReqUser, authorization: string): ActionActor {
    if (!this.available(user) || !authorization?.startsWith('Bearer '))
      throw new ForbiddenException('Actions are not enabled for this session');
    return {
      userId: user.userId || user.id,
      sessionId: createHash('sha256').update(authorization).digest('hex'),
    };
  }
  async prepare(
    user: ReqUser,
    authorization: string,
    raw: Record<string, unknown>,
  ) {
    const actor = this.actor(user, authorization);
    const { invoiceNumber, ...payment } = raw;
    if (
      typeof invoiceNumber !== 'string' ||
      !invoiceNumber.trim() ||
      invoiceNumber.length > 64
    )
      throw new BadRequestException('Provide the exact invoice number');
    const rows = await this.db.query(
      'SELECT id FROM invoices WHERE invoice_number=$1',
      [invoiceNumber.trim()],
    );
    if (rows.length !== 1) throw new NotFoundException('Invoice not found');
    const proposal = await this.engine.prepare(
      actor,
      'billing.record-payment',
      { ...payment, invoiceId: rows[0].id },
    );
    return {
      id: proposal.id,
      summary: proposal.preview.summary,
      changes: proposal.preview.changes,
      expiresAt: proposal.expiresAt,
    };
  }
  confirm(user: ReqUser, authorization: string, id: string) {
    return this.engine.confirm(this.actor(user, authorization), id);
  }
  cancel(user: ReqUser, authorization: string, id: string) {
    return this.engine.cancel(this.actor(user, authorization), id);
  }
}
