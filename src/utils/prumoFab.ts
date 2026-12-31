export type PrumoFabPlacement =
  | 'hidden'
  | 'tab_bottom'
  | 'header_top'
  | 'screen_bottom'
  | 'screen_bottom_raised';

const TAB_ROUTES = new Set(['/', '/index', '/performance', '/tags', '/menu']);
const HEADER_TOP_ROUTES = new Set(['/add', '/add-budget-category']);
const RAISED_BOTTOM_ROUTES = new Set(['/transactions']);

/**
 * Pure placement helper for the living Prumo AI button across every route.
 * Keeps the button visible on all user-facing screens while avoiding form
 * submit buttons, bottom tab bars, batch action bars, and auth/recovery modals.
 */
export function getPrumoFabPlacement(
  pathname: string,
  isPasswordRecovery: boolean,
): PrumoFabPlacement {
  if (isPasswordRecovery) return 'hidden';

  const clean = (pathname || '/').split('?')[0].replace(/\/+$/, '') || '/';

  if (clean === '/ai-chat' || clean.startsWith('/auth')) {
    return 'hidden';
  }
  if (HEADER_TOP_ROUTES.has(clean)) {
    return 'header_top';
  }
  if (TAB_ROUTES.has(clean)) {
    return 'tab_bottom';
  }
  if (RAISED_BOTTOM_ROUTES.has(clean)) {
    return 'screen_bottom_raised';
  }
  return 'screen_bottom';
}
