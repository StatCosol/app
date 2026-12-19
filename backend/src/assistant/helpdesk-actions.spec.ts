import { HelpdeskAction } from './helpdesk-actions';
import { HelpdeskService } from '../helpdesk/helpdesk.service';
const id = '123e4567-e89b-42d3-a456-426614174000';

describe('Scoped support and registration assistant actions', () => {
  const actor = { userId: id, sessionId: 'test' };
  function setup(role = 'ADMIN') {
    const ticket = {
      id,
      clientId: 'client',
      branchId: null,
      isTest: true,
      category: 'GENERIC',
      status: 'OPEN',
      assignedToUserId: null,
    };
    const repo = {
      findOne: jest.fn(async () => ticket),
      update: jest.fn(async (_where, patch) => {
        Object.assign(ticket, patch);
        return { affected: 1 };
      }),
    };
    const tx = {
      queryRunner: { isTransactionActive: true },
      getRepository: () => repo,
      query: jest.fn(async (sql: string) =>
        sql.includes('JOIN roles')
          ? [{ id, role_code: role, client_id: 'client', user_type: 'MASTER' }]
          : [],
      ),
      save: jest.fn(),
      create: jest.fn((_entity, data) => data),
    };
    const service = new HelpdeskService(
      repo as any,
      {} as any,
      {} as any,
      {} as any,
    );
    return { ticket, repo, tx, service };
  }
  it('previews support changes without saving and executes via the original domain service', async () => {
    const { service, tx, repo } = setup();
    const action = new HelpdeskAction(service, false);
    const input = { ticketId: id, status: 'RESOLVED' };
    await action.authorize(tx as any, actor);
    const preview = await action.preview(tx as any, input, false, actor);
    expect(preview.changes[0]).toEqual({
      label: 'Status',
      before: 'OPEN',
      after: 'RESOLVED',
    });
    expect(repo.update).not.toHaveBeenCalled();
    const result = await action.execute(tx as any, actor, input);
    expect(result.summary).toContain('RESOLVED');
    expect(repo.update).toHaveBeenCalledTimes(1);
  });
  it('does not let clients resolve open tickets', async () => {
    const { service, tx } = setup('CLIENT');
    await expect(
      new HelpdeskAction(service, false).preview(
        tx as any,
        { ticketId: id, status: 'RESOLVED' },
        false,
        actor,
      ),
    ).rejects.toThrow('close resolved');
  });
  it('rejects another client and unauthorized roles', async () => {
    const { service, tx, ticket } = setup('CLIENT');
    ticket.clientId = 'different-client';
    ticket.status = 'RESOLVED';
    await expect(
      new HelpdeskAction(service, false).preview(
        tx as any,
        { ticketId: id, status: 'CLOSED' },
        false,
        actor,
      ),
    ).rejects.toThrow('Not your client');
    const other = setup('AUDITOR');
    await expect(
      new HelpdeskAction(other.service, false).authorize(
        other.tx as any,
        actor,
      ),
    ).rejects.toThrow('cannot perform');
  });
  it('preserves registration correction remarks and scope without writing during preview', async () => {
    const { service, tx, repo, ticket } = setup('CLIENT');
    Object.assign(ticket, {
      category: 'COMPLIANCE',
      subCategory: 'REGISTRATION_APPLY',
      status: 'AWAITING_CLIENT',
    });
    const action = new HelpdeskAction(service, true);
    const input = {
      ticketId: id,
      action: 'RESUBMIT',
      recordScope: 'TEST',
      expectedStatus: 'AWAITING_CLIENT',
      remarks: 'Corrected test evidence',
    };
    const preview = await action.preview(tx as any, input, false, actor);
    expect(preview.changes).toContainEqual({
      label: 'Remarks',
      before: '',
      after: input.remarks,
    });
    expect(tx.save).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
    await action.execute(tx as any, actor, input);
    expect(tx.save).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        message: '[RESUBMIT] Corrected test evidence',
      }),
    );
    expect(ticket.status).toBe('IN_PROGRESS');
  });
  it('rejects wrong scope and expected status instead of forcing review', async () => {
    const { service, tx, ticket } = setup('CLIENT');
    Object.assign(ticket, {
      category: 'COMPLIANCE',
      subCategory: 'REGISTRATION_APPLY',
      status: 'AWAITING_CLIENT',
    });
    const action = new HelpdeskAction(service, true);
    const input = {
      ticketId: id,
      action: 'RESUBMIT',
      recordScope: 'ACTUAL',
      expectedStatus: 'AWAITING_CLIENT',
      remarks: 'Test',
    };
    await expect(
      action.preview(tx as any, input, false, actor),
    ).rejects.toThrow('scope changed');
    await expect(
      action.preview(
        tx as any,
        { ...input, recordScope: 'TEST', expectedStatus: 'OPEN' },
        false,
        actor,
      ),
    ).rejects.toThrow('Request changed');
  });
  it('rejects undeclared payload fields and registration bypasses', async () => {
    const { service, tx, ticket } = setup();
    const action = new HelpdeskAction(service, false);
    expect(() =>
      action.validate({ ticketId: id, status: 'CLOSED', clientId: 'other' }),
    ).toThrow();
    Object.assign(ticket, {
      category: 'COMPLIANCE',
      subCategory: 'REGISTRATION_APPLY',
      isTest: false,
    });
    await expect(
      action.preview(
        tx as any,
        { ticketId: id, status: 'RESOLVED' },
        false,
        actor,
      ),
    ).rejects.toThrow('registration review');
  });
});
