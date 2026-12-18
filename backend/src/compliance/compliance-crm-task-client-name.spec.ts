import { getMetadataArgsStorage } from 'typeorm';
import { ComplianceCrmTasksService } from './compliance-crm-tasks.service';
import { ComplianceTask } from './entities/compliance-task.entity';
import { ClientEntity } from '../clients/entities/client.entity';

describe('CRM task list client name', () => {
  function setup(rows: any[]) {
    const query = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getCount: jest.fn().mockResolvedValue(rows.length),
      getMany: jest.fn().mockResolvedValue(rows),
    };
    const service = Object.create(
      ComplianceCrmTasksService.prototype,
    ) as ComplianceCrmTasksService;
    Object.assign(service, {
      tasks: { createQueryBuilder: jest.fn(() => query) },
      assignmentsService: {
        isClientAssignedToCrm: jest.fn().mockResolvedValue(true),
      },
    });
    return { service, query };
  }

  const user: any = { userId: 'crm-1', roleCode: 'CRM' };

  it('returns each task with its client name, and nothing else about the client', async () => {
    const { service, query } = setup([
      {
        id: 7,
        clientId: 'client-1',
        status: 'SUBMITTED',
        dueDate: null,
        client: {
          id: 'client-1',
          clientName: 'Vedha Entech India Private Limited',
        },
      },
      { id: 8, clientId: 'client-1', status: 'SUBMITTED', dueDate: null },
    ]);

    const result: any = await service.crmListTasks(user, {
      clientId: 'client-1',
    });

    expect(query.leftJoin).toHaveBeenCalledWith('t.client', 'client');
    // Only the id and name are selected, so no other client column reaches the CRM list.
    expect(query.addSelect).toHaveBeenCalledWith([
      'client.id',
      'client.clientName',
    ]);
    expect(result.items[0].clientName).toBe(
      'Vedha Entech India Private Limited',
    );
    expect(result.items[0]).not.toHaveProperty('client');
    expect(result.items[1].clientName).toBeNull();
  });

  it('joins a relation and column that exist on the entities', () => {
    const relations = getMetadataArgsStorage().relations;
    const columns = getMetadataArgsStorage().columns;
    expect(
      relations.some(
        (r) => r.target === ComplianceTask && r.propertyName === 'client',
      ),
    ).toBe(true);
    expect(
      columns.some(
        (c) => c.target === ClientEntity && c.propertyName === 'clientName',
      ),
    ).toBe(true);
  });
});
