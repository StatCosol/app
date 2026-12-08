import { operationalDate } from '../../common/operational-date';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import {
  Invoice,
  InvoiceItem,
  BillingClient,
  BillingSetting,
  InvoiceAuditLog,
} from '../entities';
import {
  InvoiceStatus,
  InvoiceType,
  PaymentStatus,
  MailStatus,
  ISSUED_INVOICE_STATUSES,
} from '../enums';
import { ConvertProformaDto, CreateInvoiceDto, UpdateInvoiceDto } from '../dto';
import { BillingCalculationService } from './billing-calculation.service';
import { BillingNumberService } from './billing-number.service';
import { invoicePdfSnapshot } from '../utils/invoice-pdf-snapshot';

// Invoices can only be edited while they're still moving through the
// pre-payment workflow. Once money has been received or the invoice has
// been cancelled, its figures must stay fixed for audit/reporting integrity.
const EDITABLE_STATUSES = new Set<InvoiceStatus>([
  InvoiceStatus.DRAFT,
  InvoiceStatus.APPROVED,
  InvoiceStatus.GENERATED,
  InvoiceStatus.EMAILED,
  InvoiceStatus.OVERDUE,
]);

@Injectable()
export class InvoicesService {
  constructor(
    @InjectRepository(Invoice)
    private readonly invoiceRepo: Repository<Invoice>,
    @InjectRepository(InvoiceItem)
    private readonly itemRepo: Repository<InvoiceItem>,
    @InjectRepository(BillingClient)
    private readonly clientRepo: Repository<BillingClient>,
    @InjectRepository(BillingSetting)
    private readonly settingsRepo: Repository<BillingSetting>,
    @InjectRepository(InvoiceAuditLog)
    private readonly auditLogRepo: Repository<InvoiceAuditLog>,
    private readonly calcService: BillingCalculationService,
    private readonly numberService: BillingNumberService,
    private readonly dataSource: DataSource,
  ) {}

  async create(
    dto: CreateInvoiceDto,
    userId: string,
    recurringInvoiceId?: string,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const invoiceRepo = manager.getRepository(Invoice);
      const itemRepo = manager.getRepository(InvoiceItem);
      if (recurringInvoiceId) {
        // A retry must return the committed recurring invoice, never save over it.
        await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          `billing-recurring:${recurringInvoiceId}`,
        ]);
        const existing = await invoiceRepo.findOne({
          where: { id: recurringInvoiceId },
        });
        if (existing) {
          if (existing.billingClientId !== dto.billingClientId) {
            throw new BadRequestException('Recurring invoice client mismatch');
          }
          return existing;
        }
      }
      if (!dto.items?.length)
        throw new BadRequestException('Invoice must contain at least one item');
      const client = await manager.getRepository(BillingClient).findOne({
        where: { id: dto.billingClientId },
      });
      if (!client) throw new NotFoundException('Billing client not found');

      const settings = await manager
        .getRepository(BillingSetting)
        .findOne({ where: {} });
      const supplierStateCode = settings?.stateCode || '36';
      const clientStateCode = client.stateCode;
      const gstRate = client.defaultGstRate ?? settings?.defaultGstRate ?? 18;

      const intraState = this.calcService.isIntraState(
        supplierStateCode,
        clientStateCode,
      );

      const invoiceNumber = await this.numberService.generateInvoiceNumber(
        dto.invoiceType,
        dto.invoiceDate,
        manager,
      );
      const financialYear = this.numberService.getFinancialYear(
        new Date(dto.invoiceDate),
      );

      const dueDate = dto.dueDate ? dto.dueDate : null;

      const itemResults = dto.items.map((item) => {
        // Reimbursement / pass-through line items (e.g. statutory / government
        // fees that we collect on the client's behalf) are not a supply by us
        // and therefore do not attract GST. Force the GST rate to 0 so the
        // line is added to subtotal but contributes nothing to taxable value.
        const isReimbursement = item.isReimbursement || false;
        const itemGstRate = isReimbursement ? 0 : (item.gstRate ?? gstRate);
        return {
          ...item,
          isReimbursement,
          gstRate: itemGstRate,
          ...this.calcService.calculateItem(
            {
              quantity: item.quantity,
              rate: item.rate,
              discountAmount: item.discountAmount,
              gstRate: itemGstRate,
            },
            intraState,
          ),
        };
      });

      const totals = this.calcService.calculateInvoiceTotals(
        itemResults.map((r) => ({
          amount: r.amount,
          discountAmount: r.discountAmount,
          taxableAmount: r.taxableAmount,
          gstAmount: r.gstAmount,
          lineTotal: r.lineTotal,
        })),
        gstRate,
        intraState,
      );

      const invoice = invoiceRepo.create({
        ...(recurringInvoiceId ? { id: recurringInvoiceId } : {}),
        tenantId: client.tenantId,
        billingClientId: dto.billingClientId,
        invoiceType: dto.invoiceType,
        invoiceNumber,
        invoiceDate: dto.invoiceDate,
        dueDate,
        financialYear,
        placeOfSupply: dto.placeOfSupply || client.placeOfSupply,
        stateCode: clientStateCode,
        gstin: client.gstin,
        ...totals,
        invoiceStatus: InvoiceStatus.DRAFT,
        paymentStatus: PaymentStatus.UNPAID,
        mailStatus: MailStatus.NOT_SENT,
        remarks: dto.remarks,
        purchaseOrderNumber: dto.purchaseOrderNumber?.trim() || null,
        createdBy: userId,
        items: itemResults.map((r, idx) =>
          itemRepo.create({
            serviceCode: r.serviceCode,
            serviceDescription: r.serviceDescription,
            sacCode: r.sacCode || settings?.defaultSacCode,
            periodFrom: r.periodFrom,
            periodTo: r.periodTo,
            quantity: r.quantity,
            rate: r.rate,
            amount: r.amount,
            discountAmount: r.discountAmount,
            taxableAmount: r.taxableAmount,
            gstRate: r.gstRate,
            gstAmount: r.gstAmount,
            lineTotal: r.lineTotal,
            isReimbursement: r.isReimbursement || false,
            sequence: r.sequence || idx + 1,
          }),
        ),
      });

      return invoiceRepo.save(invoice);
    });
  }

  async findAll(query: {
    page?: number;
    limit?: number;
    status?: string;
    paymentStatus?: string;
    overdue?: string;
    clientId?: string;
    search?: string;
    fromDate?: string;
    toDate?: string;
    invoiceType?: string;
    conversionStatus?: string;
  }) {
    if (
      query.invoiceType &&
      !Object.values(InvoiceType).includes(query.invoiceType as InvoiceType)
    ) {
      throw new BadRequestException('Invalid invoice type');
    }
    if (
      query.conversionStatus &&
      !['CONVERTED', 'PENDING', 'CANCELLED'].includes(query.conversionStatus)
    ) {
      throw new BadRequestException('Invalid proforma conversion status');
    }
    if (
      query.conversionStatus &&
      query.invoiceType &&
      query.invoiceType !== 'PROFORMA'
    ) {
      throw new BadRequestException(
        'Conversion status applies only to proforma invoices',
      );
    }
    const page = query.page || 1;
    const limit = Math.min(query.limit || 25, 100);

    const qb = this.invoiceRepo
      .createQueryBuilder('inv')
      .leftJoinAndSelect('inv.billingClient', 'client')
      .leftJoinAndSelect('inv.items', 'items')
      .leftJoinAndSelect('inv.convertedInvoice', 'converted')
      .orderBy('inv.createdAt', 'DESC');

    if (query.invoiceType || query.conversionStatus) {
      qb.andWhere('inv.invoice_type = :invoiceType', {
        invoiceType: query.invoiceType || InvoiceType.PROFORMA,
      });
    }
    if (query.conversionStatus === 'PENDING') {
      qb.andWhere('converted.id IS NULL');
    } else if (query.conversionStatus) {
      qb.andWhere('converted.id IS NOT NULL');
      qb.andWhere(
        query.conversionStatus === 'CANCELLED'
          ? 'converted.invoice_status = :cancelledStatus'
          : 'converted.invoice_status != :cancelledStatus',
        { cancelledStatus: InvoiceStatus.CANCELLED },
      );
    }
    if (query.status) {
      qb.andWhere('inv.invoice_status = :status', { status: query.status });
    }
    if (query.paymentStatus) {
      if (query.paymentStatus === 'PENDING') {
        qb.andWhere(
          `inv.invoice_type = :pendingTaxInvoice AND inv.invoice_status IN (:...pendingIssuedStatuses) AND inv.payment_status IN ('UNPAID', 'PARTIALLY_PAID') AND inv.balance_outstanding > 0`,
          {
            pendingTaxInvoice: InvoiceType.TAX_INVOICE,
            pendingIssuedStatuses: ISSUED_INVOICE_STATUSES,
          },
        );
      } else {
        qb.andWhere('inv.payment_status = :paymentStatus', {
          paymentStatus: query.paymentStatus,
        });
        // Proformas retain the UNPAID storage default until converted, but they
        // are preliminary documents and must not appear in receivable filters.
        qb.andWhere('inv.invoice_type != :proforma', {
          proforma: InvoiceType.PROFORMA,
        });
      }
    }
    if (query.overdue === 'true') {
      qb.andWhere(
        `inv.invoice_type = :overdueTaxInvoice AND inv.invoice_status IN (:...overdueIssuedStatuses) AND inv.payment_status IN ('UNPAID', 'PARTIALLY_PAID') AND inv.balance_outstanding > 0 AND (inv.invoice_status = 'OVERDUE' OR (inv.due_date IS NOT NULL AND inv.due_date < :todayIst::date))`,
        {
          overdueTaxInvoice: InvoiceType.TAX_INVOICE,
          overdueIssuedStatuses: ISSUED_INVOICE_STATUSES,
          todayIst: operationalDate(),
        },
      );
    }
    if (query.clientId) {
      qb.andWhere('inv.billing_client_id = :clientId', {
        clientId: query.clientId,
      });
    }
    if (query.search) {
      qb.andWhere(
        '(inv.invoice_number ILIKE :s OR client.legal_name ILIKE :s OR converted.invoice_number ILIKE :s OR inv.proforma_reference_number ILIKE :s)',
        { s: `%${query.search}%` },
      );
    }
    if (query.fromDate) {
      qb.andWhere('inv.invoice_date >= :fromDate', {
        fromDate: query.fromDate,
      });
    }
    if (query.toDate) {
      qb.andWhere('inv.invoice_date <= :toDate', { toDate: query.toDate });
    }

    const [data, total] = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async findOne(id: string) {
    const invoice = await this.invoiceRepo.findOne({
      where: { id },
      relations: ['billingClient', 'items', 'payments', 'convertedInvoice'],
    });
    if (!invoice) throw new NotFoundException('Invoice not found');
    return invoice;
  }

  async convertProformaToTaxInvoice(
    id: string,
    dto: ConvertProformaDto,
    userId: string,
  ) {
    const purchaseOrderNumber = dto.purchaseOrderNumber?.trim();
    if (!purchaseOrderNumber) {
      throw new BadRequestException('Client PO number is required');
    }

    const taxInvoiceId = await this.dataSource.transaction(async (manager) => {
      const invoiceRepo = manager.getRepository(Invoice);

      // Lock only the Proforma row first. Loading eager one-to-many relations
      // in the locking query produces an outer join that PostgreSQL cannot
      // safely lock.
      const lockedProforma = await invoiceRepo.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
        loadEagerRelations: false,
      });
      if (!lockedProforma) {
        throw new NotFoundException('Proforma invoice not found');
      }
      if (lockedProforma.invoiceType !== InvoiceType.PROFORMA) {
        throw new BadRequestException(
          'Only a Proforma Invoice can be converted to a Tax Invoice',
        );
      }

      // A unique database constraint backs this lookup. Repeated requests,
      // including a retry after a lost response, return the original result
      // instead of issuing a second Tax Invoice.
      const existing = await invoiceRepo.findOne({
        where: { convertedFromProformaId: id },
        loadEagerRelations: false,
      });
      if (existing) return existing.id;

      if (lockedProforma.invoiceStatus === InvoiceStatus.CANCELLED) {
        throw new BadRequestException(
          'A cancelled Proforma Invoice cannot be converted',
        );
      }
      if (lockedProforma.paymentStatus !== PaymentStatus.UNPAID) {
        throw new BadRequestException(
          'A Proforma Invoice with recorded payments cannot be converted',
        );
      }

      const proforma = await invoiceRepo.findOne({
        where: { id },
        relations: ['billingClient', 'items'],
      });
      if (!proforma) {
        throw new NotFoundException('Proforma invoice not found');
      }

      const invoiceDate = dto.invoiceDate || operationalDate();
      const paymentTermsDays = proforma.billingClient?.paymentTermsDays ?? 30;
      const dueDate =
        dto.dueDate || this.calculateDueDate(invoiceDate, paymentTermsDays);
      if (dueDate < invoiceDate) {
        throw new BadRequestException(
          'Due date cannot be earlier than the Tax Invoice date',
        );
      }
      const invoiceNumber = await this.numberService.generateInvoiceNumber(
        InvoiceType.TAX_INVOICE,
        invoiceDate,
        manager,
      );

      const taxInvoice = invoiceRepo.create({
        tenantId: proforma.tenantId,
        billingClientId: proforma.billingClientId,
        invoiceType: InvoiceType.TAX_INVOICE,
        invoiceNumber,
        invoiceDate,
        dueDate,
        financialYear: this.numberService.getFinancialYear(
          new Date(invoiceDate),
        ),
        placeOfSupply: proforma.placeOfSupply,
        stateCode: proforma.stateCode,
        gstin: proforma.gstin,
        subTotal: proforma.subTotal,
        discountTotal: proforma.discountTotal,
        taxableValue: proforma.taxableValue,
        cgstRate: proforma.cgstRate,
        cgstAmount: proforma.cgstAmount,
        sgstRate: proforma.sgstRate,
        sgstAmount: proforma.sgstAmount,
        igstRate: proforma.igstRate,
        igstAmount: proforma.igstAmount,
        totalGst: proforma.totalGst,
        roundOff: proforma.roundOff,
        grandTotal: proforma.grandTotal,
        amountReceived: 0,
        balanceOutstanding: proforma.grandTotal,
        invoiceStatus: InvoiceStatus.DRAFT,
        paymentStatus: PaymentStatus.UNPAID,
        mailStatus: MailStatus.NOT_SENT,
        remarks: proforma.remarks,
        proformaReferenceNumber: proforma.invoiceNumber,
        purchaseOrderNumber,
        convertedFromProformaId: proforma.id,
        createdBy: userId,
        items: (proforma.items || []).map((item) =>
          manager.getRepository(InvoiceItem).create({
            serviceCode: item.serviceCode,
            serviceDescription: item.serviceDescription,
            sacCode: item.sacCode,
            periodFrom: item.periodFrom,
            periodTo: item.periodTo,
            quantity: item.quantity,
            rate: item.rate,
            amount: item.amount,
            discountAmount: item.discountAmount,
            taxableAmount: item.taxableAmount,
            gstRate: item.gstRate,
            gstAmount: item.gstAmount,
            lineTotal: item.lineTotal,
            isReimbursement: item.isReimbursement,
            sequence: item.sequence,
          }),
        ),
      });
      const saved = await invoiceRepo.save(taxInvoice);

      const auditRepo = manager.getRepository(InvoiceAuditLog);
      await auditRepo.save([
        auditRepo.create({
          invoiceId: proforma.id,
          action: 'CONVERT_TO_TAX_INVOICE',
          oldStatus: proforma.invoiceStatus,
          newStatus: proforma.invoiceStatus,
          changedBy: userId,
          payload: {
            taxInvoiceId: saved.id,
            taxInvoiceNumber: saved.invoiceNumber,
          },
        }),
        auditRepo.create({
          invoiceId: saved.id,
          action: 'CREATED_FROM_PROFORMA',
          oldStatus: null,
          newStatus: saved.invoiceStatus,
          changedBy: userId,
          payload: {
            proformaId: proforma.id,
            proformaNumber: proforma.invoiceNumber,
          },
        }),
      ]);

      return saved.id;
    });

    return this.findOne(taxInvoiceId);
  }

  async update(id: string, dto: UpdateInvoiceDto, userId: string) {
    await this.dataSource.transaction(async (manager) => {
      const invoiceRepo = manager.getRepository(Invoice);
      const itemRepo = manager.getRepository(InvoiceItem);
      const auditLogRepo = manager.getRepository(InvoiceAuditLog);
      await this.lockInvoice(manager, id);
      const invoice = await invoiceRepo.findOne({
        where: { id },
        relations: ['billingClient', 'items'],
      });
      if (!invoice) throw new NotFoundException('Invoice not found');

      if (!EDITABLE_STATUSES.has(invoice.invoiceStatus)) {
        throw new BadRequestException(
          `Invoice cannot be edited once it is ${invoice.invoiceStatus}. ` +
            'Invoices with recorded payments or that are cancelled are locked for editing.',
        );
      }
      if (
        invoice.paymentStatus !== PaymentStatus.UNPAID ||
        Number(invoice.amountReceived) > 0
      ) {
        throw new BadRequestException(
          'Invoice has recorded payments and cannot be edited. Reverse the payments first.',
        );
      }

      if (dto.invoiceType != null && dto.invoiceType !== invoice.invoiceType) {
        throw new BadRequestException(
          'Invoice type cannot change after a number has been assigned. Create a new invoice or use Proforma conversion.',
        );
      }
      if (dto.invoiceDate != null && dto.invoiceDate !== invoice.invoiceDate) {
        const date = new Date(dto.invoiceDate);
        if (
          !Number.isFinite(date.getTime()) ||
          this.numberService.getFinancialYear(date) !== invoice.financialYear
        ) {
          throw new BadRequestException(
            `Invoice date must remain in financial year ${invoice.financialYear}. Create a new invoice for a different financial year.`,
          );
        }
      }

      const clientChanged =
        dto.billingClientId != null &&
        dto.billingClientId !== invoice.billingClientId;
      const client = clientChanged
        ? await manager
            .getRepository(BillingClient)
            .findOne({ where: { id: dto.billingClientId } })
        : invoice.billingClient;
      if (!client) throw new NotFoundException('Billing client not found');

      const settings = await manager
        .getRepository(BillingSetting)
        .findOne({ where: {} });
      const supplierStateCode = settings?.stateCode || '36';
      const clientStateCode = clientChanged
        ? client.stateCode
        : (invoice.stateCode ?? client.stateCode);
      const savedGstRate =
        Number(invoice.cgstRate) +
        Number(invoice.sgstRate) +
        Number(invoice.igstRate);
      const gstRate =
        clientChanged && dto.items
          ? (client.defaultGstRate ?? settings?.defaultGstRate ?? 18)
          : savedGstRate;

      // Master-data edits must not change an existing invoice's tax treatment.
      const intraState =
        !clientChanged && savedGstRate > 0
          ? Number(invoice.igstRate) === 0
          : this.calcService.isIntraState(supplierStateCode, clientStateCode);

      const invoiceDate = dto.invoiceDate || invoice.invoiceDate;
      const items = dto.items;
      if (items && !items.length) {
        throw new BadRequestException('Invoice must contain at least one item');
      }

      const oldStatus = invoice.invoiceStatus;
      const before = {
        invoiceNumber: invoice.invoiceNumber,
        grandTotal: invoice.grandTotal,
        itemCount: invoice.items?.length || 0,
      };

      invoice.billingClientId = client.id;
      invoice.pdfPath = null;
      invoice.billingClient = client;
      invoice.invoiceDate = invoiceDate;
      invoice.dueDate =
        dto.dueDate !== undefined ? dto.dueDate : invoice.dueDate;
      invoice.placeOfSupply =
        dto.placeOfSupply ??
        (clientChanged ? client.placeOfSupply : invoice.placeOfSupply);
      if (clientChanged) {
        invoice.stateCode = clientStateCode;
        invoice.gstin = client.gstin;
      }
      invoice.remarks =
        dto.remarks !== undefined ? dto.remarks : invoice.remarks;
      invoice.purchaseOrderNumber =
        dto.purchaseOrderNumber !== undefined
          ? dto.purchaseOrderNumber.trim() || null
          : invoice.purchaseOrderNumber;

      if (items && items.length) {
        const itemResults = items.map((item) => {
          // Reimbursement / pass-through line items (e.g. statutory / government
          // fees) never attract GST — force the rate to 0.
          const isReimbursement = item.isReimbursement || false;
          const itemGstRate = isReimbursement ? 0 : (item.gstRate ?? gstRate);
          return {
            ...item,
            isReimbursement,
            gstRate: itemGstRate,
            ...this.calcService.calculateItem(
              {
                quantity: item.quantity,
                rate: item.rate,
                discountAmount: item.discountAmount,
                gstRate: itemGstRate,
              },
              intraState,
            ),
          };
        });

        // Replace the line items wholesale rather than trying to diff/merge —
        // simpler and avoids stale rows lingering when items are removed.
        if (invoice.items?.length) {
          await itemRepo.remove(invoice.items);
        }
        invoice.items = itemResults.map((r, idx) =>
          itemRepo.create({
            serviceCode: r.serviceCode,
            serviceDescription: r.serviceDescription,
            sacCode: r.sacCode || settings?.defaultSacCode,
            periodFrom: r.periodFrom,
            periodTo: r.periodTo,
            quantity: r.quantity,
            rate: r.rate,
            amount: r.amount,
            discountAmount: r.discountAmount,
            taxableAmount: r.taxableAmount,
            gstRate: r.gstRate,
            gstAmount: r.gstAmount,
            lineTotal: r.lineTotal,
            isReimbursement: r.isReimbursement || false,
            sequence: r.sequence || idx + 1,
          }),
        );
      }

      if (!items && clientChanged) {
        for (const item of invoice.items) {
          const recalculated = this.calcService.calculateItem(
            {
              quantity: Number(item.quantity),
              rate: Number(item.rate),
              discountAmount: Number(item.discountAmount),
              gstRate: item.isReimbursement ? 0 : Number(item.gstRate),
            },
            intraState,
          );
          for (const field of ['gstAmount', 'lineTotal'] as const) {
            if (Number(item[field]) !== recalculated[field])
              item[field] = recalculated[field];
          }
        }
      }
      if (items || clientChanged) {
        const totals = this.calcService.calculateInvoiceTotals(
          // PostgreSQL numeric columns arrive as strings on retained items.
          invoice.items.map((item) => ({
            amount: Number(item.amount),
            discountAmount: Number(item.discountAmount),
            taxableAmount: Number(item.taxableAmount),
            gstAmount: Number(item.gstAmount),
            lineTotal: Number(item.lineTotal),
          })),
          gstRate,
          intraState,
        );
        Object.assign(invoice, totals);
      }

      const saved = await invoiceRepo.save(invoice);

      await auditLogRepo.save(
        auditLogRepo.create({
          invoiceId: id,
          action: 'EDIT',
          oldStatus,
          newStatus: saved.invoiceStatus,
          changedBy: userId,
          payload: {
            before,
            after: {
              invoiceNumber: saved.invoiceNumber,
              grandTotal: saved.grandTotal,
              itemCount: saved.items?.length || 0,
            },
          },
        }),
      );
    });
    return this.findOne(id);
  }

  async approve(id: string, userId: string) {
    await this.dataSource.transaction(async (manager) => {
      const invoice = await this.lockInvoice(manager, id);
      if (invoice.invoiceStatus !== InvoiceStatus.DRAFT) {
        throw new BadRequestException('Only DRAFT invoices can be approved');
      }
      await manager.getRepository(Invoice).update(id, {
        invoiceStatus: InvoiceStatus.APPROVED,
        approvedBy: userId,
        approvedAt: new Date(),
      });
    });
    return this.findOne(id);
  }

  async cancel(id: string) {
    await this.dataSource.transaction(async (manager) => {
      const invoice = await this.lockInvoice(manager, id);
      if (invoice.invoiceStatus === InvoiceStatus.PAID) {
        throw new BadRequestException('Cannot cancel a fully paid invoice');
      }
      if (
        invoice.invoiceStatus === InvoiceStatus.PARTIALLY_PAID ||
        invoice.paymentStatus !== PaymentStatus.UNPAID ||
        Number(invoice.amountReceived) > 0
      ) {
        throw new BadRequestException(
          'Cannot cancel an invoice with recorded payments. Reverse the payments first.',
        );
      }
      await manager.getRepository(Invoice).update(id, {
        invoiceStatus: InvoiceStatus.CANCELLED,
      });
    });
    return this.findOne(id);
  }

  async updatePdfPath(id: string, pdfPath: string, renderedInvoice?: Invoice) {
    await this.dataSource.transaction(async (manager) => {
      const invoice = await this.lockInvoice(manager, id);
      if (renderedInvoice) {
        const current = await manager.getRepository(Invoice).findOne({
          where: { id },
          relations: ['billingClient', 'items'],
        });
        if (
          !current ||
          invoicePdfSnapshot(current) !== invoicePdfSnapshot(renderedInvoice)
        ) {
          throw new ConflictException(
            'Invoice changed while its PDF was generated. Please try again.',
          );
        }
      }

      // Downloads may render a fresh file while SMTP is in flight. Keep the
      // registered attachment identity until its receipt is reconciled. Real
      // invoice edits clear pdfPath, so they cannot retain this protection.
      if (invoice.pdfPath) {
        const active = await manager.query(
          `SELECT id FROM invoice_deliveries WHERE invoice_id=$1 AND pdf_path=$2
           AND status IN ('SENDING','UNKNOWN','ACCEPTED') LIMIT 1`,
          [id, invoice.pdfPath],
        );
        if (active.length) return;
      }

      // Status transitions to GENERATED only from DRAFT or APPROVED. Once an
      // invoice has been GENERATED, EMAILED, PARTIALLY_PAID, PAID, OVERDUE
      // or CANCELLED, regenerating / re-emailing / re-downloading the PDF
      // must not silently regress its workflow status.
      const allowGeneratedTransition =
        invoice.invoiceStatus === InvoiceStatus.DRAFT ||
        invoice.invoiceStatus === InvoiceStatus.APPROVED;

      const update: Partial<Invoice> = { pdfPath };
      if (allowGeneratedTransition) {
        update.invoiceStatus = InvoiceStatus.GENERATED;
      }
      await manager.getRepository(Invoice).update(id, update);
    });
  }

  private async lockInvoice(manager: EntityManager, id: string) {
    // Lock the parent before loading eager items; joined relations cannot be
    // locked safely by PostgreSQL. Payments use this same parent-row lock.
    const invoice = await manager.getRepository(Invoice).findOne({
      where: { id },
      lock: { mode: 'pessimistic_write' },
      loadEagerRelations: false,
    });
    if (!invoice) throw new NotFoundException('Invoice not found');
    return invoice;
  }

  async updateMailStatus(id: string, mailStatus: MailStatus) {
    await this.invoiceRepo.update(id, { mailStatus });
  }

  async getDashboardStats() {
    const todayIst = operationalDate();
    const issuedTaxInvoice =
      'inv.invoice_type = :taxInvoice AND inv.invoice_status IN (:...issuedStatuses)';
    const stats = await this.invoiceRepo
      .createQueryBuilder('inv')
      .setParameters({
        taxInvoice: InvoiceType.TAX_INVOICE,
        issuedStatuses: ISSUED_INVOICE_STATUSES,
        todayIst,
      })
      .select([
        'COUNT(*)::int as "totalInvoices"',
        'COUNT(*) FILTER (WHERE inv.invoice_status = \'DRAFT\')::int as "draftCount"',
        'COUNT(*) FILTER (WHERE inv.invoice_status = \'APPROVED\')::int as "approvedCount"',
        `COUNT(*) FILTER (WHERE ${issuedTaxInvoice} AND inv.payment_status IN ('UNPAID', 'PARTIALLY_PAID') AND inv.balance_outstanding > 0)::int as "pendingPaymentCount"`,
        `COUNT(*) FILTER (WHERE ${issuedTaxInvoice} AND inv.payment_status = 'PAID')::int as "paidCount"`,
        `COUNT(*) FILTER (WHERE ${issuedTaxInvoice} AND inv.payment_status IN ('UNPAID', 'PARTIALLY_PAID') AND inv.balance_outstanding > 0 AND (inv.invoice_status = 'OVERDUE' OR (inv.due_date IS NOT NULL AND inv.due_date < :todayIst::date)))::int as "overdueCount"`,
        `COALESCE(SUM(inv.grand_total) FILTER (WHERE ${issuedTaxInvoice}), 0) as "totalBilled"`,
        `COALESCE(SUM(inv.amount_received) FILTER (WHERE ${issuedTaxInvoice}), 0) as "totalReceived"`,
        `COALESCE(SUM(inv.balance_outstanding) FILTER (WHERE ${issuedTaxInvoice}), 0) as "totalOutstanding"`,
      ])
      .getRawOne();

    return {
      totalInvoices: Number(stats?.totalInvoices ?? 0),
      draftCount: Number(stats?.draftCount ?? 0),
      approvedCount: Number(stats?.approvedCount ?? 0),
      pendingPaymentCount: Number(stats?.pendingPaymentCount ?? 0),
      paidCount: Number(stats?.paidCount ?? 0),
      overdueCount: Number(stats?.overdueCount ?? 0),
      totalBilled: Number(stats?.totalBilled ?? 0),
      totalReceived: Number(stats?.totalReceived ?? 0),
      totalOutstanding: Number(stats?.totalOutstanding ?? 0),
    };
  }

  async getGstSummary(fromDate: string, toDate: string) {
    return this.invoiceRepo
      .createQueryBuilder('inv')
      .leftJoin('inv.billingClient', 'client')
      .leftJoin('inv.items', 'item')
      .select([
        'inv.invoice_number as "invoiceNumber"',
        'inv.invoice_date as "invoiceDate"',
        'client.legal_name as "clientName"',
        'client.gstin as "clientGstin"',
        `STRING_AGG(DISTINCT item.service_description, '; ') as "invoiceDescription"`,
        `STRING_AGG(DISTINCT COALESCE(item.sac_code, client.default_sac_code), ', ') as "sacHsn"`,
        'inv.taxable_value as "taxableValue"',
        'inv.cgst_amount as "cgstAmount"',
        'inv.sgst_amount as "sgstAmount"',
        'inv.igst_amount as "igstAmount"',
        'inv.grand_total as "grandTotal"',
      ])
      .where('inv.invoice_date >= :fromDate', { fromDate })
      .andWhere('inv.invoice_date <= :toDate', { toDate })
      .andWhere('inv.invoice_type = :taxInvoice', {
        taxInvoice: InvoiceType.TAX_INVOICE,
      })
      .andWhere('inv.invoice_status != :cancelled', {
        cancelled: InvoiceStatus.CANCELLED,
      })
      .andWhere('inv.invoice_status != :draft', {
        draft: InvoiceStatus.DRAFT,
      })
      .groupBy('inv.id')
      .addGroupBy('client.legal_name')
      .addGroupBy('client.gstin')
      .orderBy('inv.invoice_date', 'ASC')
      .getRawMany();
  }

  private calculateDueDate(invoiceDate: string, days: number): string {
    const d = new Date(invoiceDate);
    d.setDate(d.getDate() + days);
    return d.toISOString().split('T')[0];
  }
}
