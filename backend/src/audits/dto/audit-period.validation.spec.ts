import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { createGlobalValidationPipe } from '../../common/validators/global-validation-pipe';
import { AuditType, Frequency } from '../../common/enums';
import { CreateAuditDto } from './create-audit.dto';
import { AssignAuditorDto } from './audit-query.dto';
import { CreateManualAuditScheduleDto } from './create-manual-audit-schedule.dto';
import { ClientAuditAssignmentDto } from '../client-audit-assignment.service';
import { isCalendarDate } from './audit-period.validation';

/**
 * CRM scheduled an audit for month 13 (201) and a due date of 2072-13-25 came
 * back as a 500 "database error". Every body goes through the pipe exactly as
 * main.ts builds it.
 */
describe('audit period code and due date validation', () => {
  const pipe = createGlobalValidationPipe();
  const run = (metatype: unknown, body: unknown) =>
    pipe.transform(JSON.parse(JSON.stringify(body)), {
      type: 'body',
      metatype: metatype as never,
      data: '',
    });
  const messages = async (metatype: unknown, body: unknown) => {
    try {
      await run(metatype, body);
    } catch (e) {
      expect(e).toBeInstanceOf(BadRequestException);
      return ((e as BadRequestException).getResponse() as any).message;
    }
    throw new Error('accepted');
  };
  const uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
  const audit = (o: Record<string, unknown> = {}) => ({
    clientId: uuid,
    branchId: uuid,
    frequency: Frequency.MONTHLY,
    auditType: AuditType.SHOPS_ESTABLISHMENT,
    periodYear: 2082,
    periodCode: '2082-03',
    assignedAuditorId: uuid,
    dueDate: '2082-03-31',
    ...o,
  });

  it.each([
    ['2082-01', '2082-01'],
    ['2082-12', '2082-12'],
    ['2082-Q1', '2082-Q1'],
    ['2082-q4', '2082-Q4'],
    ['2082-H2', '2082-H2'],
    ['2082', '2082'],
    [' 2082-07 ', '2082-07'],
  ])('accepts the period code %s', async (code, saved) => {
    const out = await run(CreateAuditDto, audit({ periodCode: code }));
    expect(out.periodCode).toBe(saved);
  });

  it.each([
    '2082-13',
    '2082-00',
    '2082-1',
    '2082-Q5',
    '2082-H3',
    '2082-Q',
    'banana',
    '82-03',
    '',
  ])('refuses the period code "%s" in plain words', async (code) => {
    const msg = await messages(CreateAuditDto, audit({ periodCode: code }));
    expect(msg.join(' ')).toContain(
      'Period code must be a month (2025-01), a quarter (2025-Q1), a half year (2025-H1) or a year (2025)',
    );
  });

  it('refuses a period code outside the period year', async () => {
    const msg = await messages(
      CreateAuditDto,
      audit({ periodCode: '2083-03' }),
    );
    expect(msg).toEqual(['Period code must be in the selected period year']);
  });

  it.each([
    '2082-13-25',
    '2082-02-30',
    '2081-02-29',
    '2082-04-31',
    '25-12-2082',
    'tomorrow',
    '2082-3-1',
    '',
  ])(
    'refuses the due date "%s" with a 400, not a database error',
    async (due) => {
      const msg = await messages(CreateAuditDto, audit({ dueDate: due }));
      expect(msg).toEqual([
        'Due date must be a real date in the form YYYY-MM-DD, for example 2025-03-31',
      ]);
    },
  );

  it('accepts a leap day and an audit with no due date', async () => {
    await expect(
      run(CreateAuditDto, audit({ dueDate: '2084-02-29' })),
    ).resolves.toBeTruthy();
    const { dueDate: _omit, ...noDue } = audit();
    await expect(run(CreateAuditDto, noDue)).resolves.toBeTruthy();
  });

  it('applies the same rules to the client-wide preview and assignment', async () => {
    expect(
      await messages(
        ClientAuditAssignmentDto,
        audit({ branchId: undefined, periodCode: '2082-13' }),
      ),
    ).toEqual([
      'Period code must be a month (2025-01), a quarter (2025-Q1), a half year (2025-H1) or a year (2025)',
    ]);
    expect(
      await messages(
        ClientAuditAssignmentDto,
        audit({ branchId: undefined, dueDate: '2082-13-25' }),
      ),
    ).toEqual([
      'Due date must be a real date in the form YYYY-MM-DD, for example 2025-03-31',
    ]);
  });

  it('checks the due date when an auditor is reassigned or the audit rescheduled', async () => {
    for (const due of ['2082-13-25', '2082-02-30'])
      expect(
        await messages(AssignAuditorDto, {
          assignedAuditorId: uuid,
          dueDate: due,
        }),
      ).toEqual([
        'Due date must be a real date in the form YYYY-MM-DD, for example 2025-03-31',
      ]);
    await expect(
      run(AssignAuditorDto, { assignedAuditorId: uuid, dueDate: null }),
    ).resolves.toBeTruthy();
    await expect(
      run(AssignAuditorDto, { assignedAuditorId: uuid, dueDate: '2082-12-20' }),
    ).resolves.toBeTruthy();
  });

  it('refuses a manual schedule on a day that does not exist instead of moving it to March', async () => {
    const body = {
      clientId: uuid,
      auditType: 'CLIENT_LEVEL_AUDIT',
      auditorId: uuid,
    };
    expect(
      await messages(CreateManualAuditScheduleDto, {
        ...body,
        scheduleDate: '2082-02-30',
      }),
    ).toEqual(['Schedule date must be a real date, for example 2025-03-31']);
    expect(
      await messages(CreateManualAuditScheduleDto, {
        ...body,
        scheduleDate: '2082-02-01',
        dueDate: '2082-02-30',
      }),
    ).toEqual(['Due date must be a real date, for example 2025-03-31']);
    await expect(
      run(CreateManualAuditScheduleDto, {
        ...body,
        scheduleDate: '2082-02-28',
      }),
    ).resolves.toBeTruthy();
  });

  it('isCalendarDate knows month lengths and leap years', () => {
    expect(
      ['2082-01-31', '2084-02-29', '2000-02-29'].map(isCalendarDate),
    ).toEqual([true, true, true]);
    expect(
      ['2082-02-29', '1900-02-29', '2082-06-31', null, 20820101].map(
        isCalendarDate,
      ),
    ).toEqual([false, false, false, false, false]);
  });
});
