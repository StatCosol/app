import {
  Injectable,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { createHash } from 'crypto';
import { ReqUser } from '../access/access-scope.service';
import { InvoicePaymentsService } from '../accounts-billing/services/invoice-payments.service';
import { AssistantActions, ActionActor } from './assistant-actions';
import { PostgresActionStore } from './assistant-action-store';
import { InvoicePaymentAction } from './invoice-payment-action';
import { HelpdeskAction, HelpdeskCreateAction } from './helpdesk-actions';
import { HelpdeskService } from '../helpdesk/helpdesk.service';
import { PreferenceAction, readPreferences } from './preference-action';
import { AuditReviewAction, AdminItemAction } from './governance-actions';
import { NotificationsService } from '../notifications/notifications.service';
import { PayrollDraftAction } from './payroll-draft-action';
import { PayrollDecisionAction } from './payroll-decision-action';
import { PayrollApprovalService } from '../payroll/payroll-approval.service';
import { AttendanceService } from '../attendance/attendance.service';
import { AttendanceAction } from './attendance-action';
import { AuditListingService } from '../audits/audit-listing.service';
import { AuditAssignmentAction } from './audit-assignment-action';
import { AttendanceApprovalAction } from './attendance-approval-action';
import { ComplianceAction } from './compliance-action';
import {
  LeaveDecisionAction,
  NominationDecisionAction,
} from './approval-actions';
import { ModuleLookup, withModuleGate } from './assistant-modules';
import { ServiceEntitlementsService } from '../service-entitlements/service-entitlements.service';
import { ContractorAttendanceAction } from './contractor-attendance-action';
import { ContractorComputationService } from '../contractor/contractor-computation.service';

@Injectable()
export class AssistantWorkflowsService {
  private readonly engine: AssistantActions<import('typeorm').EntityManager>;
  constructor(
    private readonly db: DataSource,
    payments: InvoicePaymentsService,
    private readonly config: ConfigService,
    @Optional() private readonly helpdesk?: HelpdeskService,
    @Optional() private readonly payrollApproval?: PayrollApprovalService,
    @Optional() private readonly attendance?: AttendanceService,
    @Optional() private readonly auditListing?: AuditListingService,
    @Optional() entitlements?: ServiceEntitlementsService,
    @Optional()
    private readonly contractorAttendance?: ContractorComputationService,
    @Optional() notifications?: NotificationsService,
  ) {
    // Without the entitlement service the module cannot be confirmed: refuse.
    const employeeCompliance = (clientId: string) =>
      entitlements
        ? entitlements.hasModule(clientId, 'EMPLOYEE_COMPLIANCE')
        : Promise.resolve(false);
    const entitled: ModuleLookup | undefined = entitlements
      ? (clientId, module) => entitlements.hasModule(clientId, module)
      : undefined;
    const adapters = [
      new InvoicePaymentAction(payments),
      new PreferenceAction(),
      new AuditReviewAction(notifications),
      new AdminItemAction(),
      new ComplianceAction(),
      new LeaveDecisionAction(employeeCompliance),
      new NominationDecisionAction(employeeCompliance),
      new PayrollDraftAction(),
      ...(payrollApproval ? [new PayrollDecisionAction(payrollApproval)] : []),
      ...(attendance
        ? [
            new AttendanceAction(attendance),
            new AttendanceApprovalAction(attendance),
          ]
        : []),
      ...(auditListing ? [new AuditAssignmentAction(auditListing)] : []),
      ...(contractorAttendance
        ? [new ContractorAttendanceAction(contractorAttendance)]
        : []),
      ...(helpdesk
        ? [
            new HelpdeskAction(helpdesk, false),
            new HelpdeskAction(helpdesk, true),
            new HelpdeskCreateAction(helpdesk),
          ]
        : []),
    ];
    this.engine = new AssistantActions(
      new PostgresActionStore(db),
      adapters.map((adapter) => withModuleGate(adapter, entitled)),
    );
  }
  available(user: ReqUser): boolean {
    return this.actions(user).length > 0;
  }
  actions(user: ReqUser): string[] {
    if (
      !(
        this.config.get('ASK_STATCO_ACTIONS_ENABLED') === 'true' &&
        this.config.get('ASK_STATCO_DISABLED') !== 'true'
      )
    )
      return [];
    return [
      'preferences.set',
      ...(['CLIENT', 'CONTRACTOR', 'CRM'].includes(user.roleCode)
        ? ['compliance.review-task']
        : []),
      ...(user.roleCode === 'CLIENT'
        ? ['leave.decide', 'nominations.decide']
        : []),
      // Branch reviewers only, as on the attendance approval page.
      ...(this.contractorAttendance &&
      (user.roleCode === 'BRANCH_DESK' ||
        (user.roleCode === 'CLIENT' &&
          String(user.userType || '').toUpperCase() === 'BRANCH'))
        ? ['contractor-attendance.decide']
        : []),
      ...(this.attendance && user.roleCode === 'CLIENT'
        ? ['attendance.record-manual', 'attendance.approve-manual']
        : []),
      ...(['PAYROLL', 'ADMIN'].includes(user.roleCode)
        ? ['payroll.create-draft']
        : []),
      ...(this.payrollApproval &&
      ['PAYROLL', 'ADMIN', 'CLIENT', 'CCO'].includes(user.roleCode)
        ? ['payroll.review-run']
        : []),
      ...(user.roleCode === 'CRM'
        ? [
            'audits.review-report',
            ...(this.auditListing ? ['audits.assign-auditor'] : []),
          ]
        : []),
      ...(user.roleCode === 'ADMIN' ? ['admin.configure-compliance-item'] : []),
      ...(['ADMIN', 'ACCOUNTS'].includes(user.roleCode)
        ? ['billing.record-payment']
        : []),
      ...(this.helpdesk &&
      ['CLIENT', 'ADMIN', 'CRM', 'PF_TEAM'].includes(user.roleCode)
        ? ['support.change-status']
        : []),
      ...(this.helpdesk && ['CLIENT', 'CRM'].includes(user.roleCode)
        ? ['registrations.review-request']
        : []),
      ...(this.helpdesk && user.roleCode === 'CLIENT'
        ? ['requests.create']
        : []),
    ];
  }
  async preferences(user: ReqUser): Promise<Record<string, string>> {
    if (!this.available(user)) return {};
    return readPreferences(this.db.manager, user.userId || user.id);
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
    action = 'billing.record-payment',
  ) {
    const actor = this.actor(user, authorization);
    if (!this.actions(user).includes(action))
      throw new ForbiddenException('Your role cannot perform this action');
    if (action !== 'billing.record-payment') {
      const proposal = await this.engine.prepare(actor, action, raw);
      return {
        id: proposal.id,
        summary: proposal.preview.summary,
        changes: proposal.preview.changes,
        expiresAt: proposal.expiresAt,
      };
    }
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
