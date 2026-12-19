import {
  publishedObservationSql,
  seesUnpublishedObservations,
} from './client-audit-progress';
import { LegitxComplianceStatusService } from '../legitx/legitx-compliance-status.service';
import { LegitxComplianceStatusController } from '../legitx/legitx-compliance-status.controller';
import { LegitxComplianceService } from '../legitx/legitx-compliance.service';
import { BranchRegistrationsService } from '../branches/branch-registrations.service';
import { BranchReportsController } from '../branches/branch-reports.controller';
import { AuditListingService } from './audit-listing.service';
import { AuditKpiController } from './audits.controller';
import { ContractorDashboardService } from '../contractor/contractor-dashboard.service';
import {
  CORRECTIONS_SQL,
  KEY_FINDINGS_SQL,
} from '../monthly-reports/monthly-report.facts';
import { AiRiskEngineService } from '../ai/ai-risk-engine.service';

/**
 * Owner's decision: client, branch and contractor logins see an audit's
 * observations only once the findings are published (preliminary publication,
 * the field that also releases corrections) or the client report is issued.
 * Internal roles keep seeing every observation.
 */
const published = (o = 'ao') => publishedObservationSql(o, 'a');
const observationSql = (calls: unknown[][]) =>
  calls
    .map((call) => String(call[0]))
    .filter((sql) => sql.includes('audit_observations'));

describe('observations stay hidden from client logins until findings are published', () => {
  it('uses the corrections publication field and the issued report selection', () => {
    const sql = published();
    expect(sql).toContain('a.preliminary_published_at IS NOT NULL');
    expect(sql).toContain("r.status = 'PUBLISHED'");
    expect(sql).toContain('r.held_at IS NULL');
    expect(sql).toContain("r.report_type = 'CLIENT'");
    expect(sql).toContain('r.selected_observation_ids');
    expect(sql).toContain('ao.id::text');
  });

  it('lets a preliminary publication made after the issued report decide (revision)', () => {
    const sql = published();
    const later = sql.search(
      /a\.preliminary_published_at >\s+COALESCE\(p\.archived_at/,
    );
    expect(later).toBeGreaterThan(-1);
    expect(sql).toContain(
      "(r.published_date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'",
    );
    expect(sql).toContain(
      'LEFT JOIN audit_report_publications p ON p.report_id = r.id',
    );
    // the later-publication rule is checked before the issued selection
    expect(later).toBeLessThan(sql.indexOf('r.selected_observation_ids @>'));
  });

  it('lets a later preliminary publication override the issued selection only while a revision is open', () => {
    const sql = published();
    const rule = sql.match(
      /WHEN a\.preliminary_published_at >[\s\S]*?THEN TRUE/,
    )?.[0];
    expect(rule).toBeDefined();
    // a newer client report version that is not issued yet = an open revision
    expect(rule).toMatch(/AND EXISTS \(/);
    expect(rule).toContain('rev.version_no > r.version_no');
    expect(rule).toContain("rev.status <> 'PUBLISHED'");
    expect(rule).toContain("rev.report_type = 'CLIENT'");
  });

  it.each([
    ['CLIENT', false],
    ['BRANCH_DESK', false],
    ['BRANCH', false],
    ['CONTRACTOR', false],
    [undefined, false],
    ['ADMIN', true],
    ['CEO', true],
    ['CCO', true],
    ['CRM', true],
    ['AUDITOR', true],
  ])('%s sees unpublished observations: %s', (role, sees) => {
    expect(seesUnpublishedObservations(role)).toBe(sees);
  });

  describe('compliance status (Audit Impact tab, overview, branch risk)', () => {
    const run = async (clientView: boolean) => {
      const db = {
        one: jest.fn().mockResolvedValue({}),
        many: jest.fn().mockResolvedValue([]),
      };
      const svc = new LegitxComplianceStatusService(db as any);
      const p = { month: 1, year: 2092, clientId: 'c1', clientView };
      await svc.getAuditImpact(p);
      await (svc as any).getObsCounts(p);
      await (svc as any).getObsCountsByBranch(p);
      return observationSql([...db.one.mock.calls, ...db.many.mock.calls]);
    };
    it('filters every observation list and count for client and branch logins', async () => {
      const sqls = await run(true);
      expect(sqls).toHaveLength(4);
      for (const sql of sqls) expect(sql).toContain(published());
    });
    it('leaves internal views unchanged', async () => {
      for (const sql of await run(false))
        expect(sql).not.toContain(published());
    });
    it.each([
      ['CLIENT', true],
      ['BRANCH_DESK', true],
      ['CRM', false],
      ['AUDITOR', false],
      ['CCO', false],
    ])(
      'controller marks a %s request as client view: %s',
      async (role, view) => {
        const svc = { getAuditImpact: jest.fn().mockResolvedValue({}) };
        const scope = {
          resolve: jest.fn().mockResolvedValue({ clientId: 'c1' }),
        };
        const ctrl = new LegitxComplianceStatusController(
          svc as any,
          scope as any,
        );
        await ctrl.audit({ roleCode: role, userId: 'u1' } as any, {} as any);
        expect(svc.getAuditImpact.mock.calls[0][0].clientView).toBe(view);
      },
    );
  });

  it('LegitX audit observation list (client master only) is filtered', async () => {
    const db = { many: jest.fn().mockResolvedValue([]) };
    await new LegitxComplianceService(db as any).getAuditObservations(
      'audit-1',
      'c1',
    );
    expect(db.many.mock.calls[0][0]).toContain(published());
  });

  it('branch observation workspace is filtered, keeping company and branch isolation', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const svc = new BranchRegistrationsService(
      {} as any,
      { findOne: jest.fn().mockResolvedValue({ clientId: 'c1' }) } as any,
      { query } as any,
    );
    await svc.listAuditObservations('b1', 'c1');
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain(published());
    expect(sql).toContain('a.branch_id = $1');
    expect(sql).toContain('a.client_id = $2');
    expect(params).toEqual(['b1', 'c1']);
  });

  it.each([
    ['CLIENT', true],
    ['BRANCH_DESK', true],
    ['CCO', false],
  ])(
    'branch reports audit-observation export as %s filtered: %s',
    async (role, filtered) => {
      const query = jest.fn().mockResolvedValue([]);
      const ctrl = new BranchReportsController(
        { query } as any,
        { registrationScope: jest.fn().mockResolvedValue('ALL') } as any,
      );
      await ctrl.auditObservations({ roleCode: role, clientId: 'c1' } as any);
      const [sql] = observationSql(query.mock.calls);
      expect(sql.includes(published('o'))).toBe(filtered);
    },
  );

  describe('branch audit KPI on the client dashboard', () => {
    const listing = (query: jest.Mock) =>
      new AuditListingService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        { query } as any,
      );
    it('filters both KPI queries when asked and only then', async () => {
      const query = jest.fn().mockResolvedValue([]);
      await listing(query).getBranchAuditKpi('b1', '2092-01', '2092-12', true);
      await listing(query).getBranchAuditKpiSingle('b1', '2092-01', true);
      await listing(query).getBranchAuditKpi('b1', '2092-01', '2092-12');
      const sqls = observationSql(query.mock.calls);
      expect(sqls[0]).toContain(published());
      expect(sqls[1]).toContain(published());
      expect(sqls[2]).not.toContain(published());
    });
    it.each([
      ['CLIENT', true],
      ['BRANCH', true],
      ['CRM', false],
      ['ADMIN', false],
    ])('controller asks for published only as %s: %s', async (role, only) => {
      const svc = {
        getBranchAuditKpi: jest.fn().mockResolvedValue({}),
        getBranchAuditKpiSingle: jest.fn().mockResolvedValue({}),
      };
      const allow = jest.fn().mockResolvedValue(undefined);
      const ctrl = new AuditKpiController(
        svc as any,
        { assertBranchAccess: allow } as any,
        { assertBranchAllowed: allow, assertCcoBranchAllowed: allow } as any,
      );
      const user = { roleCode: role, userId: 'u1' } as any;
      await ctrl.getBranchKpi(user, 'b1', '2092-01', '2092-12');
      await ctrl.getBranchKpiSingle(user, 'b1', '2092-01');
      expect(svc.getBranchAuditKpi.mock.calls[0][3]).toBe(only);
      expect(svc.getBranchAuditKpiSingle.mock.calls[0][2]).toBe(only);
    });
  });

  it('contractor scorecards (client contractors page, contractor trend) count only published observations', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const svc = new ContractorDashboardService(
      {} as any,
      {} as any,
      { manager: { query } } as any,
      {} as any,
    );
    const start = new Date('2092-01-01');
    const end = new Date('2092-02-01');
    await (svc as any).getAuditRiskPoints('c1', ['k1'], start, end);
    await (svc as any).getAuditRiskPointsByMonth('c1', 'k1', start, end);
    const sqls = observationSql(query.mock.calls);
    expect(sqls).toHaveLength(2);
    for (const sql of sqls) expect(sql).toContain(published());
  });

  it('the client monthly report counts and quotes only published observations', () => {
    expect(CORRECTIONS_SQL).toContain(published('o'));
    expect(KEY_FINDINGS_SQL).toContain(published('o'));
  });

  describe('branch risk snapshot (client and branch dashboards)', () => {
    const run = async (publishedOnly: boolean) => {
      const query = jest.fn().mockResolvedValue([]);
      const svc = new AiRiskEngineService(
        {} as any,
        {} as any,
        { query } as any,
        {} as any,
        {} as any,
      );
      await svc.getBranchRiskSnapshot('b1', 2092, 1, publishedOnly);
      return observationSql(query.mock.calls);
    };
    it('filters observation counts for client and branch logins', async () => {
      const sqls = await run(true);
      expect(sqls).toHaveLength(2);
      for (const sql of sqls) expect(sql).toContain(published());
    });
    it('leaves internal views unchanged', async () => {
      for (const sql of await run(false))
        expect(sql).not.toContain(published());
    });
  });
});
