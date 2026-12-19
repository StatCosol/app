/**
 * No-code automation rules: WHEN <trigger> IF <conditions> THEN <steps>.
 *
 * A rule is evaluated once a day (at its `runAt` IST time) by RuleEngineService.
 * Every record the trigger matches is a "subject". Each step fires at most once
 * per subject (automation_rule_firings is unique on rule/step/subject), and a
 * step's `afterDays` counts from the day the rule first matched that subject.
 */

export const TRIGGER_TYPES = [
  'DOCUMENT_EXPIRING',
  'COMPLIANCE_DUE',
  'COMPLIANCE_OVERDUE',
  'UPLOAD_MISSING',
  'AUDIT_NC_OPEN',
  'TASK_OVERDUE',
  'PAYROLL_NOT_RELEASED',
] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

export const ACTION_TYPES = ['CREATE_TASK', 'NOTIFY', 'ESCALATE'] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

/**
 * Who an action reaches.
 * OWNER        the subject's own person (task assignee, uploader, contractor, NC addressee)
 * CRM          the client's current CRM
 * CLIENT_ADMIN the client's master (company-level) users
 * BRANCH_USERS users mapped to the subject's branch
 * AUDITOR      the audit's assigned auditor (audit triggers only)
 * ADMIN        all active administrators
 * USER         one named user (recipientUserId)
 */
export const RECIPIENT_ROLES = [
  'OWNER',
  'CRM',
  'CLIENT_ADMIN',
  'BRANCH_USERS',
  'AUDITOR',
  'ADMIN',
  'USER',
] as const;
export type RecipientRole = (typeof RECIPIENT_ROLES)[number];

/** Recipient roles a CLIENT-portal user may target: their own people only. */
export const CLIENT_RECIPIENT_ROLES: readonly RecipientRole[] = [
  'OWNER',
  'CLIENT_ADMIN',
  'BRANCH_USERS',
  'USER',
];

export const CHANNELS = ['IN_APP', 'EMAIL'] as const;
export type Channel = (typeof CHANNELS)[number];

export const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export type Priority = (typeof PRIORITIES)[number];

export type RuleOwnerRole = 'ADMIN' | 'CRM' | 'CLIENT';

export interface RuleTrigger {
  type: TriggerType;
  /** Days before expiry/due, or days since raised/overdue, depending on type. */
  days?: number;
  /** Day of the month from which a monthly trigger starts matching. */
  dayOfMonth?: number;
}

export interface RuleConditions {
  branchIds?: string[];
  stateCodes?: string[];
  categories?: string[];
  documentTypes?: string[];
  priorities?: string[];
}

export interface RuleAction {
  type: ActionType;
  recipientRole?: RecipientRole;
  recipientUserId?: string;
  channels?: string[];
  dueInDays?: number;
  priority?: Priority;
  message?: string;
}

export interface RuleStep {
  afterDays: number;
  actions: RuleAction[];
}

export interface RuleDefinition {
  clientId: string | null;
  name: string;
  description?: string | null;
  trigger: RuleTrigger;
  conditions: RuleConditions;
  steps: RuleStep[];
  runAt: string;
  maxActionsPerRun: number;
}

export interface StoredRule extends RuleDefinition {
  id: string;
  enabled: boolean;
  ownerRole: RuleOwnerRole;
  templateKey: string | null;
  version: number;
}

/** One record matched by a trigger, normalised across source tables. */
export interface RuleSubject {
  subject_key: string;
  subject_type: string;
  subject_id: string;
  client_id: string;
  branch_id: string | null;
  state_code: string | null;
  category: string | null;
  document_type: string | null;
  priority: string | null;
  title: string;
  due_date: string | null;
  owner_user_id: string | null;
  auditor_user_id: string | null;
  client_name?: string;
  branch_name?: string | null;
}

export const TRIGGER_CATALOG: Record<
  TriggerType,
  {
    label: string;
    sentence: string;
    param: 'days' | 'dayOfMonth';
    defaultValue: number;
    module: 'RENEWAL' | 'COMPLIANCE' | 'RETURNS' | 'AUDIT' | 'PAYROLL';
    help: string;
  }
> = {
  DOCUMENT_EXPIRING: {
    label: 'Document or licence expiring',
    sentence: 'a registration, licence or document expires within {n} days',
    param: 'days',
    defaultValue: 30,
    module: 'RENEWAL',
    help: 'Branch registrations, branch documents and contractor documents with an expiry date.',
  },
  COMPLIANCE_DUE: {
    label: 'Compliance item due',
    sentence: 'a return or compliance task is due within {n} days',
    param: 'days',
    defaultValue: 3,
    module: 'RETURNS',
    help: 'Pending or in-progress returns and compliance tasks.',
  },
  COMPLIANCE_OVERDUE: {
    label: 'Compliance item overdue',
    sentence: 'a return or compliance task is overdue by {n} days or more',
    param: 'days',
    defaultValue: 0,
    module: 'RETURNS',
    help: 'Use 0 for "as soon as it is overdue".',
  },
  UPLOAD_MISSING: {
    label: 'Upload missing for last month',
    sentence:
      'a required monthly upload for last month is still missing on day {n} of this month',
    param: 'dayOfMonth',
    defaultValue: 10,
    module: 'COMPLIANCE',
    help: 'Required items on last month’s compliance checklist that are pending or rejected.',
  },
  AUDIT_NC_OPEN: {
    label: 'Audit non-compliance not corrected',
    sentence:
      'an audit non-compliance is still not corrected {n} days after it was raised',
    param: 'days',
    defaultValue: 7,
    module: 'AUDIT',
    help: 'Use 0 for "as soon as it is raised".',
  },
  TASK_OVERDUE: {
    label: 'Task overdue',
    sentence: 'a task is overdue by {n} days or more',
    param: 'days',
    defaultValue: 0,
    module: 'COMPLIANCE',
    help: 'Open work-queue tasks. Tasks created by automation rules are ignored so rules cannot loop.',
  },
  PAYROLL_NOT_RELEASED: {
    label: 'Payroll not released',
    sentence: 'last month’s payroll is not released by day {n} of this month',
    param: 'dayOfMonth',
    defaultValue: 7,
    module: 'PAYROLL',
    help: 'Clients that ran payroll in the last six months and have no approved or completed run for last month.',
  },
};

/** Run limits. A rule's own limit is capped by MAX_ACTIONS_PER_RUN. */
export const MAX_ACTIONS_PER_RUN = 500;
export const MAX_SUBJECTS_PER_EVALUATION = 2000;
export const RULE_RUN_KEY = 'custom_rule';
