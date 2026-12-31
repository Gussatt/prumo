import { describe, expect, it } from 'vitest';
import { getPrumoFabPlacement } from './prumoFab';

describe('getPrumoFabPlacement', () => {
  it('hides Prumo button on /ai-chat, /auth/*, and during password recovery', () => {
    expect(getPrumoFabPlacement('/ai-chat', false)).toBe('hidden');
    expect(getPrumoFabPlacement('/auth/login', false)).toBe('hidden');
    expect(getPrumoFabPlacement('/auth/signup', false)).toBe('hidden');
    expect(getPrumoFabPlacement('/auth/callback', false)).toBe('hidden');
    expect(getPrumoFabPlacement('/', true)).toBe('hidden');
    expect(getPrumoFabPlacement('/credit-cards', true)).toBe('hidden');
  });

  it('places Prumo button above bottom tab bar on main tab screens', () => {
    for (const route of ['/', '/index', '/performance', '/tags', '/menu']) {
      expect(getPrumoFabPlacement(route, false)).toBe('tab_bottom');
    }
  });

  it('places Prumo button in top header on form screens to avoid covering submit CTA', () => {
    expect(getPrumoFabPlacement('/add', false)).toBe('header_top');
    expect(getPrumoFabPlacement('/add?type=daily', false)).toBe('header_top');
    expect(getPrumoFabPlacement('/add-budget-category', false)).toBe('header_top');
  });

  it('raises Prumo button above bottom batch bar on /transactions', () => {
    expect(getPrumoFabPlacement('/transactions', false)).toBe('screen_bottom_raised');
  });

  it('shows Prumo button at standard bottom position on secondary screens', () => {
    for (const route of [
      '/horizonte',
      '/credit-cards',
      '/annual-report',
      '/recurring',
      '/daily-calculation',
      '/diario-medio',
      '/telegram',
      '/mcp',
    ]) {
      expect(getPrumoFabPlacement(route, false)).toBe('screen_bottom');
    }
  });
});
