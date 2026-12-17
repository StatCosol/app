import { AuditListingService } from './audit-listing.service';
import { AuditsService } from './audits.service';

const audit = {
  id: 'audit',
  clientId: 'client',
  assignedAuditorId: 'c69afcd7-9491-4e24-9178-ada8a8c94c86',
  assignedAuditor: { name: 'Asha Auditor' },
  status: 'PLANNED',
} as any;
const counts = {
  createQueryBuilder: () => {
    const q: any = { getCount: async () => 0 };
    q.where = q.andWhere = () => q;
    return q;
  },
};
const hint = (r: any) =>
  r.checklist.find((c: any) => c.key === 'auditor_assigned').hint;

describe('readiness names the auditor, never the stored id', () => {
  it.each([
    [audit, 'Asha Auditor'],
    [{ ...audit, assignedAuditor: null }, 'Assigned'],
    [{ ...audit, assignedAuditorId: null }, 'Assignment required'],
  ])('in both portals', async (row, expected) => {
    const listing: any = Object.create(AuditListingService.prototype);
    Object.assign(listing, {
      observationRepo: counts,
      getForCrm: async () => row,
    });
    expect(hint(await listing.getReadinessForCrm({}, 'audit'))).toBe(expected);
    const audits: any = Object.create(AuditsService.prototype);
    audits.observationRepo = counts;
    expect(hint(await audits.buildReadinessSnapshot(row))).toBe(expected);
  });
});
