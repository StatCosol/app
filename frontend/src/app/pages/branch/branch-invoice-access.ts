import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { catchError, map, of } from 'rxjs';
import { ClientPayrollSettingsService } from '../../core/client-payroll-settings.service';

const invoiceContractorModules = ['CONTRACTOR_AUDIT', 'CONTRACTOR_DOCUMENTS'];

export function hasContractorInvoices(auth: AuthService): boolean {
  return invoiceContractorModules.some((code) => auth.hasModule(code));
}

// Contractor evidence review stands on its own. Payroll-only customers still
// require the existing branch payroll grant.
export const branchInvoiceAccessGuard: CanActivateFn = () => {
  const auth = inject(AuthService);
  if (hasContractorInvoices(auth)) return true;
  const fallback = inject(Router).parseUrl('/branch/dashboard');
  if (!auth.hasModule('PAYROLL')) return fallback;
  return inject(ClientPayrollSettingsService)
    .get()
    .pipe(
      map((settings) => (settings?.allowBranchPayrollAccess === true ? true : fallback)),
      catchError(() => of(fallback)),
    );
};
