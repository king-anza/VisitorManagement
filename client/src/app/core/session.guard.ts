import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { Session } from './session';

export const authGuard: CanActivateFn = () => inject(Session).authenticated() || inject(Router).createUrlTree(['/sign-in']);
export const guestGuard: CanActivateFn = () => !inject(Session).authenticated() || inject(Router).createUrlTree(['/']);
export const moduleGuard = (module: 'visitors'|'appointments'|'queue'): CanActivateFn => () => {
  const session = inject(Session);
  return session.moduleVisible(module) || inject(Router).createUrlTree(['/native/employees']);
};

export const adminGuard: CanActivateFn = () => inject(Session).user()?.role==='admin' || inject(Router).createUrlTree(['/native/visitors']);
