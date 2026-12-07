import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

export const roleGuard = (roles: string[]): CanActivateFn => {
  return (_route, state) => {
    const auth = inject(AuthService);
    const router = inject(Router);

    // If not logged in, redirect to appropriate login page
    if (!auth.isLoggedIn || !auth.isLoggedIn()) {
      // Employee routes or current ESS URL -> ESS login; everything else -> main login
      const pathname = window.location.pathname || '';
      if (
        roles.includes('EMPLOYEE') ||
        state?.url?.startsWith('/ess/') ||
        pathname.startsWith('/ess/') ||
        pathname.startsWith('/app/ess/')
      ) {
        return router.parseUrl('/ess/login');
      }
      return router.createUrlTree(['/login'], { queryParams: { returnUrl: state.url } });
    }

    const role = auth.getRoleCode();

    // If role not allowed, redirect to the correct dashboard for the user's actual role
    if (!roles.includes(role)) {
      // Use the centralized redirect map from AuthService
      const redirectPath = auth.getRoleRedirectPath(role);
      if (redirectPath) {
        return router.parseUrl(redirectPath);
      }
      // Unknown role — go to login
      return router.createUrlTree(['/login'], { queryParams: { returnUrl: state.url } });
    }

    return true;
  };
};
