/** These are fixed server-owned tools, never arbitrary endpoints or method names. */
export const WORKFLOW_TOOLS = [
  {
    action: 'contractor-attendance.decide',
    name: 'prepare_contractor_attendance_decision',
    description:
      "Preview approving a contractor's submitted monthly attendance exactly as submitted, or returning it to the contractor. Use the id of the item from waiting_items; never guess an id. Only after the user names the contractor, the month and the decision, and gives review remarks in their own words. Cannot change days or overtime: corrections are made on the attendance approval page. Does not execute.",
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'decision', 'remarks'],
      properties: {
        id: { type: 'string' },
        decision: { type: 'string', enum: ['APPROVE', 'RETURN'] },
        remarks: {
          type: 'string',
          description: 'Review remarks, at least 5 characters',
        },
      },
    },
  },
  {
    action: 'leave.decide',
    name: 'prepare_leave_decision',
    description:
      "Preview approving or rejecting one leave request that is awaiting approval. Use the id of the item from waiting_items; never guess an id. Only after the user names the request and the decision. A rejection needs the reason in the user's own words. Does not execute.",
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'decision', 'remarks'],
      properties: {
        id: { type: 'string' },
        decision: { type: 'string', enum: ['APPROVE', 'REJECT'] },
        remarks: {
          type: 'string',
          description: 'Reason when rejecting; may be empty when approving',
        },
      },
    },
  },
  {
    action: 'nominations.decide',
    name: 'prepare_nomination_decision',
    description:
      "Preview approving or rejecting one nomination that is awaiting approval. Use the id of the item from waiting_items; never guess an id. Only after the user names the request and the decision. A rejection needs the reason in the user's own words. Does not execute.",
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'decision', 'remarks'],
      properties: {
        id: { type: 'string' },
        decision: { type: 'string', enum: ['APPROVE', 'REJECT'] },
        remarks: {
          type: 'string',
          description: 'Reason when rejecting; may be empty when approving',
        },
      },
    },
  },
  {
    action: 'audits.assign-auditor',
    name: 'prepare_audit_assignment',
    description:
      'Preview assigning an existing audit to an active auditor. Ask for exact audit and auditor IDs and actual/test scope. Does not create a new audit or change branch/contractor scope.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['auditId', 'assignedAuditorId', 'recordScope'],
      properties: {
        auditId: { type: 'string' },
        assignedAuditorId: { type: 'string' },
        recordScope: { type: 'string', enum: ['ACTUAL', 'TEST'] },
      },
    },
  },
  {
    action: 'attendance.approve-manual',
    name: 'prepare_manual_attendance_approval',
    description:
      'Preview approval of explicitly selected pending manual attendance IDs. Never infer records or include FaceDesk/device attendance. Does not calculate payroll or accrue leave.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['ids'],
      properties: {
        ids: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          uniqueItems: true,
          items: { type: 'string' },
        },
      },
    },
  },
  {
    action: 'payroll.create-draft',
    name: 'prepare_payroll_draft',
    description:
      'Preview a new payroll draft only. Ask for client ID, period, category, explicit employee IDs, title and actual/test scope. Optional branch ID limits scope. Test title must start TEST ONLY. This does not calculate, approve or pay salaries or accrue leave.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: [
        'clientId',
        'periodYear',
        'periodMonth',
        'payrollCategory',
        'employeeIds',
        'title',
        'recordScope',
      ],
      properties: {
        clientId: { type: 'string' },
        branchId: { type: 'string' },
        periodYear: { type: 'integer' },
        periodMonth: { type: 'integer' },
        payrollCategory: { type: 'string', enum: ['REGULAR', 'INTERN'] },
        employeeIds: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 500,
        },
        title: { type: 'string' },
        recordScope: { type: 'string', enum: ['ACTUAL', 'TEST'] },
      },
    },
  },
  {
    action: 'payroll.review-run',
    name: 'prepare_payroll_decision',
    description:
      'Preview submission of an already processed payroll run, CCO approval/rejection, or authorized reversion to draft. Ask for run ID, desired decision, remarks and actual/test scope. Never bypass calculation, prechecks or CCO approval.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['runId', 'decision', 'recordScope', 'remarks'],
      properties: {
        runId: { type: 'string' },
        decision: {
          type: 'string',
          enum: ['SUBMIT', 'APPROVE', 'REJECT', 'REVERT'],
        },
        recordScope: { type: 'string', enum: ['ACTUAL', 'TEST'] },
        remarks: { type: 'string' },
      },
    },
  },
  {
    action: 'attendance.record-manual',
    name: 'prepare_manual_attendance',
    description:
      'Preview manual attendance submission/correction for one employee and date. Ask for all hours, status and reason. Optional check-in/out use HH:mm. Cannot change device or FaceDesk attendance, recalculate payroll, or change leave balances.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: [
        'employeeId',
        'date',
        'status',
        'workedHours',
        'overtimeHours',
        'remarks',
      ],
      properties: {
        employeeId: { type: 'string' },
        date: { type: 'string' },
        status: {
          type: 'string',
          enum: [
            'PRESENT',
            'ABSENT',
            'HALF_DAY',
            'ON_LEAVE',
            'HOLIDAY',
            'WEEK_OFF',
          ],
        },
        workedHours: { type: 'number' },
        overtimeHours: { type: 'number' },
        checkIn: { type: 'string' },
        checkOut: { type: 'string' },
        remarks: { type: 'string' },
      },
    },
  },
  {
    action: 'compliance.review-task',
    name: 'prepare_compliance_decision',
    description:
      'Preview submission or resubmission of existing uploaded compliance evidence, or CRM approval/correction. Ask for task ID, decision, remarks and actual/test scope. Evidence must already exist; this tool never invents or uploads documents.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['taskId', 'decision', 'recordScope', 'remarks'],
      properties: {
        taskId: { type: 'integer' },
        decision: { type: 'string', enum: ['SUBMIT', 'APPROVE', 'CORRECTION'] },
        recordScope: { type: 'string', enum: ['ACTUAL', 'TEST'] },
        remarks: { type: 'string' },
      },
    },
  },
  {
    action: 'audits.review-report',
    name: 'prepare_audit_report_review',
    description:
      'Preview CRM approval or publication of the latest audit report. Ask for audit and report IDs, actual/test scope and remarks. Never invent IDs or publish without explicit user instruction. Approval and publication are separate confirmations.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['auditId', 'reportId', 'decision', 'recordScope', 'remarks'],
      properties: {
        auditId: { type: 'string' },
        reportId: { type: 'string' },
        decision: { type: 'string', enum: ['APPROVE', 'PUBLISH'] },
        recordScope: { type: 'string', enum: ['ACTUAL', 'TEST'] },
        remarks: { type: 'string' },
      },
    },
  },
  {
    action: 'admin.configure-compliance-item',
    name: 'prepare_admin_compliance_configuration',
    description:
      'Preview an explicitly requested global compliance-master name, active flag and frequency change. Ask for the exact item ID and all requested values. Never infer legal frequencies or applicability.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['itemId', 'name', 'isActive', 'frequency'],
      properties: {
        itemId: { type: 'string' },
        name: { type: 'string' },
        isActive: { type: 'boolean' },
        frequency: {
          type: 'string',
          enum: [
            'MONTHLY',
            'QUARTERLY',
            'HALF_YEARLY',
            'ANNUAL',
            'EVENT_BASED',
            'ON_DEMAND',
          ],
        },
      },
    },
  },
];
