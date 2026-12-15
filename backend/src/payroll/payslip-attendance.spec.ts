import { PayrollPayslipsService } from './payroll-payslips.service';
import { PayslipGeneratorService } from './services/payslip-generator.service';

describe('Payslip attendance snapshots', () => {
  for (const path of ['preview', 'archive']) {
    it.each([0, 2, undefined])(
      'keeps %s saved holidays without processing attendance for ' + path,
      async (holidays) => {
        const service = Object.create(
          path === 'preview'
            ? PayrollPayslipsService.prototype
            : PayslipGeneratorService.prototype,
        );
        const summary = jest.fn(async () => [
          { employeeId: 'test', holidays: 5, weekOffs: 1 },
        ]);
        const holidayWork = jest.fn(async () => ({ test: 7 }));
        Object.assign(service, {
          attendanceService: { getMonthlySummary: summary },
          holidayService: { getApprovedHolidayWorkDays: holidayWork },
          leavePolicyRepo: { count: async () => 0 },
          leaveLedgerRepo: { find: async () => [] },
          leaveBalanceRepo: { findOne: async () => null },
        });
        const values: Record<string, number> = {
          WEEK_OFFS: 4,
          HOLIDAY_DBL_DAYS: 0,
        };
        if (holidays !== undefined) values.HOLIDAYS = holidays;
        const args = ['test', 'client', 2026, 11];
        const map = new Map(Object.entries(values));
        if (path === 'preview')
          await service.enrichLeaveAttendanceValues(values, ...args);
        else await service.enrichValueMap(map, ...args);
        const result = path === 'preview' ? values : Object.fromEntries(map);
        expect(result.HOLIDAYS).toBe(holidays);
        expect(result.WEEK_OFFS).toBe(4);
        expect(result.HOLIDAY_DBL_DAYS).toBe(0);
        expect(summary).not.toHaveBeenCalled();
        expect(holidayWork).not.toHaveBeenCalled();
      },
    );
  }
});
