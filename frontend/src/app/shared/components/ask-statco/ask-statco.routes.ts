/** Record kinds the backend cites (see backend assistant-tools.service.ts). */
export interface AskCitation {
  ref: string;
  kind:
    | 'TASK'
    | 'COMPLIANCE_TASK'
    | 'REGISTRATION'
    | 'BRANCH_DOCUMENT'
    | 'AUDIT'
    | 'NC'
    | 'PAYROLL_RUN'
    | 'LEAVE'
    | 'ATTENDANCE'
    | 'PAYSLIP'
    | 'LEAVE_REQUEST'
    | 'NOMINATION'
    | 'CONTRACTOR_ATTENDANCE'
    | 'NOTICE'
    | 'RETURN'
    | 'TICKET';
  id: string;
  label: string;
  detail?: string;
  auditId?: string;
}

export type Portal =
  | 'admin' | 'ceo' | 'cco' | 'crm' | 'auditor' | 'client' | 'branch' | 'contractor'
  | 'payroll' | 'ess' | 'accounts' | 'sales' | 'pf-team' | 'time-office';

const PORTALS: Portal[] = [
  'admin', 'ceo', 'cco', 'crm', 'auditor', 'client', 'branch', 'contractor',
  'payroll', 'ess', 'accounts', 'sales', 'pf-team', 'time-office',
];

export interface AskBriefLine { area: string; label: string; total: number; overdue: number }

/** The question a brief line asks when clicked. */
export function briefQuestion(line: AskBriefLine): string {
  const q: Record<string, string> = {
    MY_WORK: 'What is in my work queue?',
    LEAVE: 'Which leave requests are waiting for my approval?',
    NOMINATIONS: 'Which nominations are waiting for my approval?',
    CONTRACTOR_ATTENDANCE: 'Which contractor attendance is waiting on me?',
    NOTICES: 'Which notices are still open?',
    RETURNS: 'Which statutory returns are not yet closed?',
    SUPPORT: 'Which support requests are still open?',
  };
  return q[line.area] || 'What is waiting on me?';
}

/** The portal a URL belongs to, or null for login / public pages. */
export function portalOf(url: string): Portal | null {
  const first = (url || '').split(/[?#]/)[0].split('/').filter(Boolean)[0] as Portal;
  return PORTALS.includes(first) ? first : null;
}

const MY_WORK: Portal[] = ['admin', 'auditor', 'branch', 'cco', 'ceo', 'client', 'contractor', 'crm', 'payroll'];

/**
 * Where a cited record opens in the current portal. Only routes that exist in
 * that portal's routing are used; anything else falls back to the dashboard.
 */
export function citationRoute(
  portal: Portal | null,
  c: AskCitation,
): { path: string[]; queryParams?: Record<string, string> } {
  const p = portal || 'dashboard';
  const at = (...rest: string[]) => ({ path: ['/', p, ...rest] });
  const home = () => at('dashboard');
  switch (c.kind) {
    case 'TASK':
      return MY_WORK.includes(p as Portal) ? at('my-work') : home();
    case 'COMPLIANCE_TASK':
      if (p === 'client' || p === 'branch') return at('compliance', 'status');
      if (p === 'crm') return at('compliance', 'tasks');
      return MY_WORK.includes(p as Portal) ? at('my-work') : home();
    case 'REGISTRATION':
      if (p === 'client') return at('compliance', 'registrations');
      if (p === 'branch' || p === 'crm') return at('registrations');
      return home();
    case 'BRANCH_DOCUMENT':
      if (p === 'branch' || p === 'crm') return at('documents');
      if (p === 'client') return at('compliance', 'registrations');
      return home();
    case 'AUDIT':
      if (['client', 'branch', 'crm', 'auditor'].includes(p)) return at('audits');
      if (p === 'admin') return at('audit-follow-ups');
      return MY_WORK.includes(p as Portal) ? at('my-work') : home();
    case 'NC':
      if ((p === 'branch' || p === 'contractor') && c.auditId) return at('audits', c.auditId, 'non-compliances');
      if (['client', 'crm', 'auditor'].includes(p)) return at('audits');
      if (p === 'admin') return at('audit-follow-ups');
      return home();
    case 'PAYROLL_RUN':
      if (p === 'payroll') return at('runs');
      if (p === 'client') return at('payroll');
      if (p === 'crm') return at('payroll-status');
      if (p === 'cco') return at('payroll-approvals');
      return home();
    case 'LEAVE':
      return p === 'ess' ? at('leave') : home();
    case 'ATTENDANCE':
      return p === 'ess' ? at('attendance') : home();
    case 'PAYSLIP':
      return p === 'ess' ? at('payslips') : home();
    case 'LEAVE_REQUEST':
    case 'NOMINATION':
      return p === 'client' ? at('approvals') : home();
    case 'CONTRACTOR_ATTENDANCE':
      if (p === 'branch') return at('attendance', 'contractor');
      if (p === 'client') return at('contractor-payroll');
      // Where a vendor sees returned sheets, the branch's remarks, and resubmits.
      if (p === 'contractor') return at('payroll-computation');
      return home();
    case 'NOTICE':
      return ['client', 'branch', 'crm'].includes(p) ? at('notices') : home();
    case 'RETURN':
      if (p === 'crm') return at('returns');
      if (p === 'client') return at('compliance', 'returns');
      return home();
    case 'TICKET':
      if (p === 'client') return at('queries');
      if (['branch', 'crm', 'admin'].includes(p)) return at('helpdesk');
      return home();
    default:
      return home();
  }
}

const STARTERS: Partial<Record<Portal, string[]>> = {
  client: [
    'What compliance is overdue right now?',
    'Which licences or registrations expire in the next 60 days?',
    'What is our compliance score this month, and why?',
    'Which audit corrections are still open?',
  ],
  branch: [
    'What is due for my branch in the next 7 days?',
    'Which of my registrations are expiring?',
    'Are there open audit corrections for my branch?',
    'Find our factory licence',
  ],
  crm: [
    'Which of my companies have overdue compliance?',
    'Which licences expire in the next 30 days?',
    'What is in my work queue?',
    'Open audit corrections across my companies',
  ],
  cco: [
    'Which companies have overdue compliance?',
    'What is the compliance score this month, and why?',
    'Open audit corrections',
  ],
  auditor: [
    'Which of my audits are still open?',
    'Which corrections are waiting for re-verification?',
    'What is in my work queue?',
  ],
  contractor: [
    'What is in my work queue?',
    'Do I have open audit corrections?',
    'What is the status of my audits?',
  ],
  payroll: [
    'Which payroll runs are still in draft?',
    'Was any payroll run rejected, and why?',
    'What is in my work queue?',
  ],
  admin: [
    'What is overdue across all companies?',
    'Which payroll runs are awaiting approval?',
    'Which licences expire in the next 30 days?',
    'What is in my work queue?',
  ],
  ceo: [
    'What is overdue across all companies?',
    'Average audit score over the last year',
    'Which licences expire in the next 30 days?',
  ],
  ess: [
    'How much leave do I have left?',
    'Show my attendance for the last 30 days',
    'Is my latest payslip available?',
    'What happened to my last leave request?',
  ],
};

export function starterQuestions(portal: Portal | null): string[] {
  return (portal && STARTERS[portal]) || ['What can you help me with?'];
}
