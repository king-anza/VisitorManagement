import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { Session } from './session';

export const authGuard: CanActivateFn = () => inject(Session).authenticated() || inject(Router).createUrlTree(['/sign-in']);
export const guestGuard: CanActivateFn = () => !inject(Session).authenticated() || inject(Router).createUrlTree(['/']);
export const adminGuard: CanActivateFn = () => inject(Session).user()?.role==='admin' || inject(Router).createUrlTree(['/native/employees']);
export const clinicalWorkspaceGuard: CanActivateFn = route => {
  const session=inject(Session),router=inject(Router);
  return !session.user()?.clinicalOnly||route.routeConfig?.path==='medical-dashboard'||router.createUrlTree(['/native/medical-dashboard']);
};
export const moduleGuard: CanActivateFn = route => {
  const session=inject(Session),router=inject(Router),settings=session.settings(),key=route.data['module'] as 'visitorsEnabled'|'appointmentsEnabled'|'queueEnabled';
  if(session.user()?.clinicalOnly&&route.routeConfig?.path==='medical-dashboard')return true; // API reports a disabled healthcare module without a redirect loop.
  const roles=route.data['roles'] as string[]|undefined;
  return (settings?.[key]!==false&&(!roles||roles.includes(session.user()?.role||'')))||router.createUrlTree(['/native/employees']);
};
export const safetyGuard: CanActivateFn = () => ['admin','receptionist','security'].includes(inject(Session).user()?.role||'')||inject(Router).createUrlTree(['/native/employees']);
