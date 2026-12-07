import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

export const moduleAccessGuard = (moduleCode: string | string[]): CanActivateFn => {
  return (_route, state) => {
    const auth = inject(AuthService);
    const router = inject(Router);
    const allowed = Array.isArray(moduleCode)
      ? auth.hasAnyModule(moduleCode)
      : auth.hasModule(moduleCode);
    if (allowed) return true;
    const fallback = state.url.startsWith('/branch')
      ? '/branch/dashboard'
      : auth.getClientModuleHomePath();
    return router.parseUrl(fallback);
  };
};
