import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  IsUUID,
  validateSync,
  IsBoolean,
  IsIn,
  IsString,
  MinLength,
  MaxLength,
} from 'class-validator';
import { createHash } from 'crypto';
import { ReqUser } from '../access/access-scope.service';
import {
  HelpdeskService,
  UpdateTicketStatusDto,
  CreateTicketDto,
} from '../helpdesk/helpdesk.service';
import {
  RegistrationActionDto,
  isRegistrationRequest,
} from '../helpdesk/registration-request-policy';
import {
  ActionActor,
  ActionAdapter,
  ActionPreview,
  ActionResult,
} from './assistant-actions';

class SupportInput extends UpdateTicketStatusDto {
  @IsUUID() ticketId: string;
}
class RegistrationInput extends RegistrationActionDto {
  @IsUUID() ticketId: string;
}

/** Reload identity from the transaction, never trust model-supplied role or scope. */
export async function currentUser(
  tx: EntityManager,
  actor: ActionActor,
): Promise<ReqUser> {
  const [row] = await tx.query(
    `SELECT u.id,u.client_id,u.user_type,u.employee_id,r.code AS role_code
    FROM users u JOIN roles r ON r.id=u.role_id
    WHERE u.id=$1 AND u.is_active=true AND u.deleted_at IS NULL`,
    [actor.userId],
  );
  if (!row) throw new ForbiddenException('Account is no longer active');
  const branches =
    row.role_code === 'CLIENT' || row.role_code === 'BRANCH_DESK'
      ? await tx.query('SELECT branch_id FROM user_branches WHERE user_id=$1', [
          actor.userId,
        ])
      : [];
  return {
    id: row.id,
    userId: row.id,
    roleCode: row.role_code,
    clientId: row.client_id,
    userType: row.user_type,
    employeeId: row.employee_id,
    email: '',
    branchIds: branches.map((b: { branch_id: string }) => b.branch_id),
    assignedClientIds: [],
  };
}

class RequestInput {
  @IsIn(['PF', 'ESI', 'PAYSLIP', 'COMPLIANCE', 'AUDIT', 'GENERIC'])
  category: string;
  @IsIn([
    'GENERAL',
    'REGISTRATION_APPLY',
    'REGISTRATION_AMEND',
    'REGISTRATION_RENEW',
    'REGISTRATION_CLOSE',
  ])
  requestType: string;
  @IsUUID() branchId: string;
  @IsBoolean() isTest: boolean;
  @IsIn(['LOW', 'NORMAL', 'HIGH', 'CRITICAL']) priority: string;
  @IsString() @MinLength(1) @MaxLength(20000) description: string;
}

/** Request creation uses the same scope/reference validation as the existing portal. */
export class HelpdeskCreateAction implements ActionAdapter<EntityManager> {
  readonly name = 'requests.create';
  constructor(private readonly helpdesk: HelpdeskService) {}
  validate(raw: unknown): RequestInput {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new BadRequestException('Request details are required');
    const input = Object.assign(new RequestInput(), raw);
    if (
      validateSync(input, { whitelist: true, forbidNonWhitelisted: true })
        .length ||
      !input.description?.trim()
    )
      throw new BadRequestException(
        'Provide branch, request type, scope, priority and description',
      );
    if (input.requestType !== 'GENERAL' && input.category !== 'COMPLIANCE')
      throw new BadRequestException('Registration requests use Compliance');
    return input;
  }
  async authorize(tx: EntityManager, actor: ActionActor) {
    if ((await currentUser(tx, actor)).roleCode !== 'CLIENT')
      throw new ForbiddenException('Client request access required');
  }
  private dto(input: RequestInput): CreateTicketDto {
    return {
      category: input.category,
      branchId: input.branchId,
      isTest: input.isTest,
      subCategory: input.requestType === 'GENERAL' ? null : input.requestType,
      priority: input.priority,
      description: input.description.trim(),
    };
  }
  async preview(
    tx: EntityManager,
    raw: unknown,
    _lock: boolean,
    actor?: ActionActor,
  ): Promise<ActionPreview> {
    if (!actor) throw new ForbiddenException('Authenticated preview required');
    const input = this.validate(raw),
      user = await currentUser(tx, actor);
    const ticket = await this.helpdesk.clientCreateTicket(
      user,
      this.dto(input),
      tx,
      true,
    );
    const changes = [
      { label: 'Client', before: '', after: ticket.clientId },
      { label: 'Branch', before: '', after: ticket.branchId || '' },
      {
        label: 'Record scope',
        before: '',
        after: ticket.isTest ? 'TEST' : 'ACTUAL',
      },
      { label: 'Category', before: '', after: ticket.category },
      { label: 'Request type', before: '', after: input.requestType },
      { label: 'Priority', before: '', after: ticket.priority },
      { label: 'Description', before: '', after: ticket.description },
    ];
    return {
      summary: 'Submit a new request for review',
      revision: createHash('sha256')
        .update(JSON.stringify(changes))
        .digest('hex'),
      changes,
    };
  }
  async execute(
    tx: EntityManager,
    actor: ActionActor,
    raw: unknown,
  ): Promise<ActionResult> {
    const ticket = await this.helpdesk.clientCreateTicket(
      await currentUser(tx, actor),
      this.dto(this.validate(raw)),
      tx,
    );
    return {
      status: 'AWAITING_APPROVAL',
      summary: `Request ${ticket.id} submitted for review (${ticket.status})`,
      recordIds: [ticket.id],
    };
  }
}

export class HelpdeskAction implements ActionAdapter<EntityManager> {
  readonly name: string;
  constructor(
    private readonly helpdesk: HelpdeskService,
    private readonly registration: boolean,
  ) {
    this.name = registration
      ? 'registrations.review-request'
      : 'support.change-status';
  }
  validate(raw: unknown): SupportInput | RegistrationInput {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new BadRequestException('Action details are required');
    const input = Object.assign(
      this.registration ? new RegistrationInput() : new SupportInput(),
      raw,
    );
    if (
      validateSync(input, { whitelist: true, forbidNonWhitelisted: true })
        .length
    )
      throw new BadRequestException(
        'Provide the request ID and valid workflow details',
      );
    return input;
  }
  async authorize(tx: EntityManager, actor: ActionActor): Promise<void> {
    const user = await currentUser(tx, actor);
    const allowed = this.registration
      ? ['CLIENT', 'CRM']
      : ['CLIENT', 'ADMIN', 'CRM', 'PF_TEAM'];
    if (!allowed.includes(user.roleCode))
      throw new ForbiddenException('Your role cannot perform this action');
  }
  private async run(
    tx: EntityManager,
    actor: ActionActor,
    input: SupportInput | RegistrationInput,
    preview: boolean,
  ) {
    const user = await currentUser(tx, actor);
    if (this.registration)
      return this.helpdesk.registrationAction(
        user,
        input.ticketId,
        input as RegistrationInput,
        tx,
        preview,
      );
    const ticket = await this.helpdesk.updateTicketStatusScoped(
      user,
      input.ticketId,
      input as SupportInput,
      tx,
      true,
    );
    if (!ticket || isRegistrationRequest(ticket))
      throw new BadRequestException('Use the registration review workflow');
    if (preview) return ticket;
    return this.helpdesk.updateTicketStatusScoped(
      user,
      input.ticketId,
      input as SupportInput,
      tx,
      false,
    );
  }
  // Actor is required for a domain preview so scoped validation can run without writes.
  async preview(
    tx: EntityManager,
    raw: unknown,
    _lock: boolean,
    actor?: ActionActor,
  ): Promise<ActionPreview> {
    if (!actor) throw new ForbiddenException('Authenticated preview required');
    const input = this.validate(raw);
    const ticket = await this.run(tx, actor, input, true);
    if (!ticket) throw new BadRequestException('Request not found');
    const target = this.registration
      ? {
          REVIEW: 'IN_PROGRESS',
          CORRECTION: 'AWAITING_CLIENT',
          RESUBMIT: 'IN_PROGRESS',
          APPROVE: 'RESOLVED',
        }[(input as RegistrationInput).action]
      : (input as SupportInput).status;
    return {
      summary: `${this.registration ? 'Registration request' : 'Support ticket'} ${ticket.id}`,
      revision: createHash('sha256')
        .update(
          JSON.stringify([
            ticket.id,
            ticket.clientId,
            ticket.branchId,
            ticket.status,
            ticket.assignedToUserId,
            ticket.updatedAt,
            ticket.isTest,
          ]),
        )
        .digest('hex'),
      changes: [
        { label: 'Status', before: ticket.status, after: target },
        {
          label: 'Record scope',
          before: ticket.isTest ? 'TEST' : 'ACTUAL',
          after: ticket.isTest ? 'TEST' : 'ACTUAL',
        },
        ...(this.registration
          ? [
              {
                label: 'Remarks',
                before: '',
                after: (input as RegistrationInput).remarks,
              },
            ]
          : []),
      ],
    };
  }
  async execute(
    tx: EntityManager,
    actor: ActionActor,
    raw: unknown,
  ): Promise<ActionResult> {
    const ticket = await this.run(tx, actor, this.validate(raw), false);
    if (!ticket)
      throw new BadRequestException('Saved request could not be verified');
    return {
      status: 'COMPLETED',
      summary: `Request ${ticket.id} is now ${ticket.status}`,
      recordIds: [ticket.id],
    };
  }
}
