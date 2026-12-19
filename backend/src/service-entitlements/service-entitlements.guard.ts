import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ServiceEntitlementsService } from './service-entitlements.service';
import { ServiceModuleCode } from './service-entitlements.constants';

type ServiceModuleRequirement = ServiceModuleCode | ServiceModuleCode[];

/** Legacy ESS personal-phone routes — always rejected after module retirement. */
const RETIRED_MOBILE_ESS_ROUTE_PATTERNS: RegExp[] = [
  /^\/?(api\/v1\/)?mobile-attendance\/enrollment\/self\b/i,
  /^\/?(api\/v1\/)?mobile-attendance\/enrollment\/employees\b/i,
  /^\/?(api\/v1\/)?mobile-attendance\/enrollment\/reenroll-requests\b/i,
];

const BLOCKED_ROUTE_MODULES: Array<[RegExp, ServiceModuleRequirement]> = [
  [/^\/?(api\/v1\/)?client\/contractors\/dashboard\b/i, 'CONTRACTOR_AUDIT'],
  [
    /^\/?(api\/v1\/)?client\/contractors\b/i,
    ['CONTRACTOR_AUDIT', 'CONTRACTOR_DOCUMENTS'],
  ],
  [
    /^\/?(api\/v1\/)?client\/contractor-employees\b/i,
    ['CONTRACTOR_AUDIT', 'CONTRACTOR_DOCUMENTS'],
  ],
  [
    /^\/?(api\/v1\/)?client\/contractor-required-documents\b/i,
    'CONTRACTOR_DOCUMENTS',
  ],
  [/^\/?(api\/v1\/)?legitx\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?client\/audits\b/i, 'CONTRACTOR_AUDIT'],
  [/^\/?(api\/v1\/)?audit-kpi\/branch\b/i, 'CONTRACTOR_AUDIT'],
  [
    /^\/?(api\/v1\/)?contractor\/(dashboard|compliance|documents|employees|audits|audit-non-compliances|computation)\b/i,
    'CONTRACTOR_PORTAL',
  ],
  [/^\/?(api\/v1\/)?(payroll|client\/payroll|branch\/payroll)\b/i, 'PAYROLL'],
  [/^\/?(api\/v1\/)?client-dashboard\/pf-esi-summary\b/i, 'PAYROLL'],
  [
    /^\/?(api\/v1\/)?client-dashboard\/contractor-upload-summary\b/i,
    'CONTRACTOR_DOCUMENTS',
  ],
  [/^\/?(api\/v1\/)?client\/dashboard\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?client\/employees\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?employees\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?client\/master-data\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?client\/attendance\b/i, 'EMPLOYEE_ATTENDANCE'],
  [/^\/?(api\/v1\/)?appraisal\b/i, 'APPRAISAL'],
  [/^\/?(api\/v1\/)?client\/approvals\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?client\/nominations\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?branch-approvals\b/i, 'EMPLOYEE_COMPLIANCE'],
  [
    /^\/?(api\/v1\/)?client\/branches\/documents\/[^/]+\/reupload\b/i,
    'EMPLOYEE_COMPLIANCE',
  ],
  [
    /^\/?(api\/v1\/)?client\/branches\/registration-(summary|alerts)\b/i,
    'EMPLOYEE_COMPLIANCE',
  ],
  [
    /^\/?(api\/v1\/)?client\/branches\/[^/]+\/(documents|mcd|registrations|registration-summary)\b/i,
    'EMPLOYEE_COMPLIANCE',
  ],
  [
    /^\/?(api\/v1\/)?client\/branches\/[^/]+\/audit-observations\b/i,
    'CONTRACTOR_AUDIT',
  ],
  [/^\/?(api\/v1\/)?branch\/audit-non-compliances\b/i, 'CONTRACTOR_AUDIT'],
  [
    /^\/?(api\/v1\/)?branch\/reports\/audit-observations\b/i,
    'CONTRACTOR_AUDIT',
  ],
  [
    /^\/?(api\/v1\/)?branch\/reports\/contractor-uploads\b/i,
    'CONTRACTOR_DOCUMENTS',
  ],
  [
    /^\/?(api\/v1\/)?branch\/reports\/(registration-expiry|compliance-summary|pf-esic-status|headcount)\b/i,
    'EMPLOYEE_COMPLIANCE',
  ],
  [
    /^\/?(api\/v1\/)?client\/branches\b/i,
    [
      'EMPLOYEE_COMPLIANCE',
      'CONTRACTOR_AUDIT',
      'CONTRACTOR_DOCUMENTS',
      'CONTRACTOR_FACE_ATTENDANCE',
    ],
  ],
  [/^\/?(api\/v1\/)?client\/compliance\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?client\/branch-compliance\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?branch\/compliance-docs\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?branch\/uploads\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?client\/expiry-visibility\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?client\/returns\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?returns\/upload\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?client\/unit-documents\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?branch\/unit-documents\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?client\/safety-documents\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?branch\/safety-documents\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?client\/notices\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?branch\/notices\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?calendar\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?risk\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?sla\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?escalations\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?compliance-notifications\b/i, 'EMPLOYEE_COMPLIANCE'],
  [/^\/?(api\/v1\/)?client\/biometric\b/i, 'EMPLOYEE_ATTENDANCE'],
  [/^\/?(api\/v1\/)?facedesk\b/i, 'CONTRACTOR_FACE_ATTENDANCE'],
  [
    /^\/?(api\/v1\/)?mobile-attendance\/devices\b/i,
    'CONTRACTOR_FACE_ATTENDANCE',
  ],
  [
    /^\/?(api\/v1\/)?mobile-attendance\/enrollment\/contractors\b/i,
    'CONTRACTOR_FACE_ATTENDANCE',
  ],
  [
    /^\/?(api\/v1\/)?mobile-attendance\/enrollment\/(kiosk|deactivate)\b/i,
    'CONTRACTOR_FACE_ATTENDANCE',
  ],
  [
    /^\/?(api\/v1\/)?mobile-attendance\/enrollment\/contractor-reenroll-requests\b/i,
    'CONTRACTOR_FACE_ATTENDANCE',
  ],
  [
    /^\/?(api\/v1\/)?mobile-attendance\/punches\/review\b/i,
    'CONTRACTOR_ATTENDANCE',
  ],
  [
    /^\/?(api\/v1\/)?mobile-attendance\/punches\/contractor\b/i,
    'CONTRACTOR_ATTENDANCE',
  ],
];

const MOBILE_ATTENDANCE_DEVICE_LIST_PATTERN =
  /^\/?(api\/v1\/)?mobile-attendance\/devices\/?$/i;
const MOBILE_ATTENDANCE_DEVICE_LIST_MODULES: ServiceModuleCode[] = [
  'CONTRACTOR_FACE_ATTENDANCE',
];

@Injectable()
export class ServiceEntitlementsGuard implements CanActivate {
  constructor(private readonly entitlements: ServiceEntitlementsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<any>();
    const user = req.user;
    if (!user?.clientId) return true;

    const role = String(user.roleCode || user.role || '').toUpperCase();
    if (
      ![
        'CLIENT',
        // Branch users sign in as CLIENT with userType BRANCH, so they are
        // already covered. BRANCH_DESK is the label the rest of the code also
        // accepts as a stored role; a login carrying it follows the same
        // company package instead of skipping the check.
        'BRANCH_DESK',
        'CONTRACTOR',
        'EMPLOYEE',
        'TIME_OFFICE_EXECUTIVE',
        'TIME_OFFICE_MANAGER',
      ].includes(role)
    )
      return true;

    const path = String(req.originalUrl || req.url || '')
      .replace(/\?.*$/, '')
      .replace(/^\/+/, '');
    const method = String(req.method || '').toUpperCase();

    if (
      RETIRED_MOBILE_ESS_ROUTE_PATTERNS.some((pattern) => pattern.test(path))
    ) {
      throw new ForbiddenException(
        'ESS Mobile Attendance has been retired for this organization',
      );
    }

    if (method === 'GET' && MOBILE_ATTENDANCE_DEVICE_LIST_PATTERN.test(path)) {
      await this.entitlements.assertAnyModule(
        user.clientId,
        MOBILE_ATTENDANCE_DEVICE_LIST_MODULES,
      );
      return true;
    }

    const match = BLOCKED_ROUTE_MODULES.find(([pattern]) => pattern.test(path));
    if (!match) return true;

    const requirement = match[1];
    if (Array.isArray(requirement)) {
      await this.entitlements.assertAnyModule(user.clientId, requirement);
    } else {
      await this.entitlements.assertModule(user.clientId, requirement);
    }
    return true;
  }
}
