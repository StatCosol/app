import { RuleDefinition } from './rule.types';

export interface RuleTemplate {
  key: string;
  name: string;
  description: string;
  /**
   * The hard-coded Control Centre job this template reproduces, if any.
   * Enabling such a template while that job is on sends people the same
   * reminder twice — the job and the rule keep separate delivery records.
   */
  mirrors: string | null;
  overlapNote: string | null;
  /** Portals that may use the template (CLIENT rules may only reach their own people). */
  roles: ('ADMIN' | 'CRM' | 'CLIENT')[];
  definition: Omit<RuleDefinition, 'clientId'>;
}

/** Built-in templates. Rules created from them always start disabled. */
export const RULE_TEMPLATES: RuleTemplate[] = [
  {
    key: 'mirror-expiry-renewals',
    name: 'Renew expiring documents (same as built-in Expiry renewals)',
    description:
      'Thirty days before a registration or document expires, give the branch a renewal task and a reminder.',
    mirrors: 'expiry',
    overlapNote:
      'Mirrors the Control Centre "Expiry renewals" job. Turn that job off for this company before enabling, or branch users get two tasks and two reminders.',
    roles: ['ADMIN', 'CRM'],
    definition: {
      name: 'Renew expiring documents',
      trigger: { type: 'DOCUMENT_EXPIRING', days: 30 },
      conditions: {},
      steps: [
        {
          afterDays: 0,
          actions: [
            {
              type: 'CREATE_TASK',
              recipientRole: 'BRANCH_USERS',
              dueInDays: 21,
              priority: 'HIGH',
            },
            {
              type: 'NOTIFY',
              recipientRole: 'BRANCH_USERS',
              channels: ['IN_APP'],
            },
          ],
        },
      ],
      runAt: '08:00',
      maxActionsPerRun: 200,
    },
  },
  {
    key: 'mirror-overdue-tasks',
    name: 'Escalate overdue tasks to CRM (same as built-in Task reminders)',
    description: 'When a task passes its due date, tell the company’s CRM.',
    mirrors: 'task_reminders',
    overlapNote:
      'Mirrors the overdue-escalation half of the Control Centre "Task reminders" job. Enabling both sends the CRM two escalations per task.',
    roles: ['ADMIN', 'CRM'],
    definition: {
      name: 'Escalate overdue tasks',
      trigger: { type: 'TASK_OVERDUE', days: 0 },
      conditions: {},
      steps: [
        {
          afterDays: 0,
          actions: [
            { type: 'ESCALATE', recipientRole: 'CRM', channels: ['IN_APP'] },
          ],
        },
      ],
      runAt: '09:00',
      maxActionsPerRun: 200,
    },
  },
  {
    key: 'mirror-nc-reminders',
    name: 'Remind auditor about open findings (same as built-in Audit corrections)',
    description:
      'Remind the assigned auditor while an audit non-compliance is open.',
    mirrors: 'nc_reminders',
    overlapNote:
      'Mirrors the Control Centre "Audit corrections" job, which reminds daily; this rule reminds once per finding. Running both duplicates the first reminder.',
    roles: ['ADMIN', 'CRM'],
    definition: {
      name: 'Remind auditor about open findings',
      trigger: { type: 'AUDIT_NC_OPEN', days: 0 },
      conditions: {},
      steps: [
        {
          afterDays: 0,
          actions: [
            { type: 'NOTIFY', recipientRole: 'AUDITOR', channels: ['IN_APP'] },
          ],
        },
      ],
      runAt: '09:00',
      maxActionsPerRun: 200,
    },
  },
  {
    key: 'mirror-overdue-filings',
    name: 'Tell CRM about overdue filings (same as built-in Overdue filing alerts)',
    description:
      'Notify the CRM when a return is overdue; escalate to administrators after 7 days.',
    mirrors: 'filing_overdue',
    overlapNote:
      'Mirrors the Control Centre "Overdue filing alerts" job. Turn that job off for the company first, or the CRM is alerted twice.',
    roles: ['ADMIN'],
    definition: {
      name: 'Overdue filings',
      trigger: { type: 'COMPLIANCE_OVERDUE', days: 0 },
      conditions: {},
      steps: [
        {
          afterDays: 0,
          actions: [
            { type: 'NOTIFY', recipientRole: 'CRM', channels: ['IN_APP'] },
          ],
        },
        {
          afterDays: 7,
          actions: [
            { type: 'ESCALATE', recipientRole: 'ADMIN', channels: ['IN_APP'] },
          ],
        },
      ],
      runAt: '09:30',
      maxActionsPerRun: 200,
    },
  },
  {
    key: 'payroll-not-released',
    name: 'Chase unreleased payroll',
    description:
      'If last month’s payroll is not released by the 7th, remind the company; escalate to the CRM three days later.',
    mirrors: null,
    overlapNote: null,
    roles: ['ADMIN', 'CRM'],
    definition: {
      name: 'Chase unreleased payroll',
      trigger: { type: 'PAYROLL_NOT_RELEASED', dayOfMonth: 7 },
      conditions: {},
      steps: [
        {
          afterDays: 0,
          actions: [
            {
              type: 'NOTIFY',
              recipientRole: 'CLIENT_ADMIN',
              channels: ['IN_APP', 'EMAIL'],
            },
          ],
        },
        {
          afterDays: 3,
          actions: [
            {
              type: 'ESCALATE',
              recipientRole: 'CRM',
              channels: ['IN_APP', 'EMAIL'],
            },
          ],
        },
      ],
      runAt: '10:00',
      maxActionsPerRun: 100,
    },
  },
  {
    key: 'upload-missing-chase',
    name: 'Chase missing monthly uploads',
    description:
      'From the 10th, remind branches about last month’s missing uploads, remind again after 3 days and escalate to the company after 7.',
    mirrors: null,
    overlapNote: null,
    roles: ['ADMIN', 'CRM', 'CLIENT'],
    definition: {
      name: 'Chase missing monthly uploads',
      trigger: { type: 'UPLOAD_MISSING', dayOfMonth: 10 },
      conditions: {},
      steps: [
        {
          afterDays: 0,
          actions: [
            {
              type: 'NOTIFY',
              recipientRole: 'BRANCH_USERS',
              channels: ['IN_APP'],
            },
          ],
        },
        {
          afterDays: 3,
          actions: [
            {
              type: 'NOTIFY',
              recipientRole: 'BRANCH_USERS',
              channels: ['IN_APP', 'EMAIL'],
            },
          ],
        },
        {
          afterDays: 7,
          actions: [
            {
              type: 'ESCALATE',
              recipientRole: 'CLIENT_ADMIN',
              channels: ['IN_APP', 'EMAIL'],
            },
          ],
        },
      ],
      runAt: '09:00',
      maxActionsPerRun: 200,
    },
  },
  {
    key: 'nc-not-corrected',
    name: 'Escalate uncorrected audit findings',
    description:
      'When an audit finding is still open 14 days after it was raised, create a correction task for the branch and alert the company.',
    mirrors: null,
    overlapNote: null,
    roles: ['ADMIN', 'CRM', 'CLIENT'],
    definition: {
      name: 'Escalate uncorrected audit findings',
      trigger: { type: 'AUDIT_NC_OPEN', days: 14 },
      conditions: {},
      steps: [
        {
          afterDays: 0,
          actions: [
            {
              type: 'CREATE_TASK',
              recipientRole: 'BRANCH_USERS',
              dueInDays: 7,
              priority: 'HIGH',
            },
            {
              type: 'ESCALATE',
              recipientRole: 'CLIENT_ADMIN',
              channels: ['IN_APP', 'EMAIL'],
            },
          ],
        },
      ],
      runAt: '09:00',
      maxActionsPerRun: 200,
    },
  },
];
