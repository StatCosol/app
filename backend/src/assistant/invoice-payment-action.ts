import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { EntityManager } from 'typeorm';
import { IsUUID, validateSync } from 'class-validator';
import { RecordPaymentDto } from '../accounts-billing/dto';
import { Invoice } from '../accounts-billing/entities';
import { InvoicePaymentsService } from '../accounts-billing/services/invoice-payments.service';
import {
  InvoiceStatus,
  InvoiceType,
  PaymentMode,
} from '../accounts-billing/enums';
import {
  ActionActor,
  ActionAdapter,
  ActionPreview,
  ActionResult,
} from './assistant-actions';

class PaymentActionInput extends RecordPaymentDto {
  @IsUUID()
  invoiceId: string;
}

/** Registered behind ASK_STATCO_ACTIONS_ENABLED; retains billing permissions. */
export class InvoicePaymentAction implements ActionAdapter<EntityManager> {
  readonly name = 'billing.record-payment';
  constructor(private readonly payments: InvoicePaymentsService) {}

  validate(raw: unknown): PaymentActionInput {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new BadRequestException('Payment details are required');
    }
    const input = Object.assign(new PaymentActionInput(), raw);
    if (
      validateSync(input, { whitelist: true, forbidNonWhitelisted: true })
        .length
    ) {
      throw new BadRequestException(
        'Provide a valid invoice, amount, payment date and payment mode',
      );
    }
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(input.paymentDate) ||
      new Date(input.paymentDate).toISOString().slice(0, 10) !==
        input.paymentDate
    ) {
      throw new BadRequestException(
        'Payment date must be a valid calendar date',
      );
    }
    if (
      input.amountReceived -
        (input.tdsAmount || 0) -
        (input.otherDeduction || 0) <=
      0
    ) {
      throw new BadRequestException('Net receipt must be positive');
    }
    if (
      input.paymentMode !== PaymentMode.CASH &&
      !input.referenceNumber?.trim()
    ) {
      throw new BadRequestException('Provide the payment reference');
    }
    return input;
  }

  async authorize(tx: EntityManager, actor: ActionActor): Promise<void> {
    // Mirrors the existing payment endpoint: only active ADMIN/ACCOUNTS users.
    const rows = await tx.query(
      `SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id
       WHERE u.id=$1 AND u.is_active=true AND u.deleted_at IS NULL
         AND r.code IN ('ADMIN','ACCOUNTS')`,
      [actor.userId],
    );
    if (!rows.length)
      throw new ForbiddenException('Your role cannot record invoice payments');
  }

  async preview(
    tx: EntityManager,
    raw: unknown,
    lock: boolean,
  ): Promise<ActionPreview> {
    const input = this.validate(raw);
    const query = tx
      .getRepository(Invoice)
      .createQueryBuilder('inv')
      .where('inv.id = :id', { id: input.invoiceId });
    if (lock) query.setLock('pessimistic_write');
    const invoice = await query.getOne();
    if (!invoice) throw new NotFoundException('Invoice not found');
    if (
      invoice.invoiceType === InvoiceType.PROFORMA ||
      [InvoiceStatus.DRAFT, InvoiceStatus.CANCELLED].includes(
        invoice.invoiceStatus,
      )
    ) {
      throw new BadRequestException(
        'Only issued tax invoices can receive payments',
      );
    }
    const outstanding =
      Number(invoice.grandTotal) - Number(invoice.amountReceived);
    if (!Number.isFinite(outstanding) || input.amountReceived > outstanding) {
      throw new BadRequestException(
        'Payment exceeds the current invoice balance',
      );
    }
    const money = (amount: number) => amount.toFixed(2);
    const tds = input.tdsAmount || 0,
      deduction = input.otherDeduction || 0;
    const changes = [
      {
        label: 'Invoice',
        before: invoice.invoiceNumber,
        after: invoice.invoiceNumber,
      },
      {
        label: 'Outstanding (INR)',
        before: money(outstanding),
        after: money(outstanding - input.amountReceived),
      },
      {
        label: 'Gross receipt (INR)',
        before: '',
        after: money(input.amountReceived),
      },
      { label: 'TDS (INR)', before: '', after: money(tds) },
      { label: 'Other deduction (INR)', before: '', after: money(deduction) },
      {
        label: 'Net cash received (INR)',
        before: '',
        after: money(input.amountReceived - tds - deduction),
      },
      ...(
        [
          'paymentDate',
          'paymentMode',
          'referenceNumber',
          'bankName',
          'remarks',
        ] as const
      ).map((key) => ({
        label: key,
        before: '',
        after: String(input[key] || ''),
      })),
    ];
    return {
      summary: `Record receipt against ${invoice.invoiceNumber}`,
      changes,
      revision: createHash('sha256')
        .update(
          JSON.stringify([
            invoice.id,
            invoice.tenantId,
            invoice.billingClientId,
            invoice.updatedAt,
            invoice.invoiceStatus,
            invoice.grandTotal,
            invoice.amountReceived,
          ]),
        )
        .digest('hex'),
    };
  }

  async execute(
    tx: EntityManager,
    actor: ActionActor,
    raw: unknown,
  ): Promise<ActionResult> {
    const input = this.validate(raw);
    const { invoiceId, ...payment } = input;
    const saved = await this.payments.recordPayment(
      invoiceId,
      payment,
      actor.userId,
      tx,
    );
    return {
      status: 'COMPLETED',
      summary: `Receipt ${saved.receiptNumber} recorded`,
      recordIds: [saved.id],
    };
  }
}
