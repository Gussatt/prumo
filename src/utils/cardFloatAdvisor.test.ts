import { describe, expect, it, vi } from 'vitest';
import type { CreditCard } from '../db/db';
import { computeCardFloatAdvisor } from './cardFloatAdvisor';
import { resolveCreditCardDueDate } from './creditCardCycle';
import { toDateKey } from './dateKey';
import { compositeHex, ensureBadgeTextTone, getContrastRatio } from './color';
import { translations } from '../context/translations';

vi.mock('../context/ThemeContext', () => ({ useTheme: vi.fn() }));

import { COLOR_SCHEME_LIST } from '../styles/theme';

const makeCard = (overrides: Partial<CreditCard> = {}): CreditCard => ({
  id: 'card-1',
  name: 'Nubank',
  closingDay: 10,
  dueDay: 20,
  color: '#9333EA',
  deletedAt: null,
  ...overrides,
});

describe('computeCardFloatAdvisor', () => {
  it('returns empty result when cards list is empty', () => {
    const result = computeCardFloatAdvisor({
      cards: [],
      today: '2026-03-15',
    });

    expect(result).toEqual({
      todayKey: '2026-03-15',
      bestCard: null,
      rankedCards: [],
      unconfiguredCardCount: 0,
      allConfiguredLimitsFull: false,
    });
  });

  it('ignores soft-deleted cards and counts missing/invalid closingDay or dueDay as unconfigured', () => {
    const cards: CreditCard[] = [
      makeCard({ id: 'deleted', name: 'Deleted', deletedAt: '2026-01-01T00:00:00Z' }),
      makeCard({ id: 'missing-close', closingDay: null, dueDay: 10 }),
      makeCard({ id: 'missing-due', closingDay: 10, dueDay: undefined }),
      makeCard({ id: 'zero-close', closingDay: 0, dueDay: 10 }),
      makeCard({ id: 'neg-due', closingDay: 10, dueDay: -3 }),
      makeCard({ id: 'over-31', closingDay: 32, dueDay: 10 }),
      makeCard({ id: 'nan-close', closingDay: Number.NaN, dueDay: 10 }),
      makeCard({ id: 'inf-due', closingDay: 10, dueDay: Number.POSITIVE_INFINITY }),
    ];

    const result = computeCardFloatAdvisor({
      cards,
      today: '2026-03-15',
    });

    expect(result.bestCard).toBeNull();
    expect(result.rankedCards).toEqual([]);
    expect(result.unconfiguredCardCount).toBe(7);
    expect(result.allConfiguredLimitsFull).toBe(false);
  });

  it('handles a single configured card and reports today float and next best buy date', () => {
    const card = makeCard({ id: 'single', name: 'Inter', closingDay: 22, dueDay: 5 });
    const result = computeCardFloatAdvisor({
      cards: [card],
      today: '2026-01-10',
    });

    expect(result.rankedCards).toHaveLength(1);
    expect(result.unconfiguredCardCount).toBe(0);
    expect(result.allConfiguredLimitsFull).toBe(false);
    expect(result.bestCard).toEqual({
      cardId: 'single',
      cardName: 'Inter',
      cardColor: '#9333EA',
      closingDay: 22,
      dueDay: 5,
      floatDays: 26, // Jan 10 -> Feb 5
      dueDateKey: '2026-02-05',
      windowState: 'open',
      daysUntilClose: 12,
      nextBestBuyDateKey: '2026-01-23',
      daysUntilBestBuy: 13,
      expectedPeakFloatDays: 41, // Jan 23 -> Mar 5 (2026 non-leap Feb = 28d)
      availableAmount: null,
      isLimitFull: false,
    });
  });

  it('distinguishes purchase ON closingDay (closes_today, min float) vs closingDay + 1 (just_opened, peak float)', () => {
    const card = makeCard({ id: 'c1', closingDay: 15, dueDay: 25 });

    // 2 days before closing -> closing_soon
    const twoDaysBefore = computeCardFloatAdvisor({ cards: [card], today: '2026-03-13' });
    expect(twoDaysBefore.bestCard?.windowState).toBe('closing_soon');
    expect(twoDaysBefore.bestCard?.daysUntilClose).toBe(2);

    // 1 day before closing -> closing_soon
    const oneDayBefore = computeCardFloatAdvisor({ cards: [card], today: '2026-03-14' });
    expect(oneDayBefore.bestCard?.windowState).toBe('closing_soon');
    expect(oneDayBefore.bestCard?.daysUntilClose).toBe(1);

    // ON closingDay -> closes_today (minimum float = 10d, next best buy = tomorrow)
    const onClosing = computeCardFloatAdvisor({ cards: [card], today: '2026-03-15' });
    expect(onClosing.bestCard?.windowState).toBe('closes_today');
    expect(onClosing.bestCard?.daysUntilClose).toBe(0);
    expect(onClosing.bestCard?.floatDays).toBe(10);
    expect(onClosing.bestCard?.dueDateKey).toBe('2026-03-25');
    expect(onClosing.bestCard?.nextBestBuyDateKey).toBe('2026-03-16');
    expect(onClosing.bestCard?.daysUntilBestBuy).toBe(1);
    expect(onClosing.bestCard?.expectedPeakFloatDays).toBe(40);

    // closingDay + 1..3 -> just_opened (peak float = 40d on Mar 16)
    const dayAfter = computeCardFloatAdvisor({ cards: [card], today: '2026-03-16' });
    expect(dayAfter.bestCard?.windowState).toBe('just_opened');
    expect(dayAfter.bestCard?.floatDays).toBe(40);
    expect(dayAfter.bestCard?.dueDateKey).toBe('2026-04-25');
    expect(dayAfter.bestCard?.daysUntilClose).toBe(30);
    expect(dayAfter.bestCard?.nextBestBuyDateKey).toBe('2026-04-16');

    const dayTwo = computeCardFloatAdvisor({ cards: [card], today: '2026-03-17' });
    expect(dayTwo.bestCard?.windowState).toBe('just_opened');

    const dayThree = computeCardFloatAdvisor({ cards: [card], today: '2026-03-18' });
    expect(dayThree.bestCard?.windowState).toBe('just_opened');

    // Day 4 -> open
    const dayFour = computeCardFloatAdvisor({ cards: [card], today: '2026-03-19' });
    expect(dayFour.bestCard?.windowState).toBe('open');
  });

  it('handles closingDay = 31 across Feb non-leap (2026), Feb leap (2028), and 30-day April', () => {
    const card = makeCard({ id: 'c31', closingDay: 31, dueDay: 10 });

    // Non-leap Feb 2026 (28 days)
    const feb28NonLeap = computeCardFloatAdvisor({ cards: [card], today: '2026-02-28' });
    expect(feb28NonLeap.bestCard?.windowState).toBe('closes_today');
    expect(feb28NonLeap.bestCard?.daysUntilClose).toBe(0);
    expect(feb28NonLeap.bestCard?.dueDateKey).toBe('2026-03-10');
    expect(feb28NonLeap.bestCard?.floatDays).toBe(10);
    expect(feb28NonLeap.bestCard?.nextBestBuyDateKey).toBe('2026-03-01');
    expect(feb28NonLeap.bestCard?.expectedPeakFloatDays).toBe(40);

    const mar1AfterNonLeap = computeCardFloatAdvisor({ cards: [card], today: '2026-03-01' });
    expect(mar1AfterNonLeap.bestCard?.windowState).toBe('just_opened');
    expect(mar1AfterNonLeap.bestCard?.dueDateKey).toBe('2026-04-10');
    expect(mar1AfterNonLeap.bestCard?.floatDays).toBe(40);

    // Leap Feb 2028 (29 days)
    const feb28Leap = computeCardFloatAdvisor({ cards: [card], today: '2028-02-28' });
    expect(feb28Leap.bestCard?.windowState).toBe('closing_soon');
    expect(feb28Leap.bestCard?.daysUntilClose).toBe(1);

    const feb29Leap = computeCardFloatAdvisor({ cards: [card], today: '2028-02-29' });
    expect(feb29Leap.bestCard?.windowState).toBe('closes_today');
    expect(feb29Leap.bestCard?.daysUntilClose).toBe(0);
    expect(feb29Leap.bestCard?.dueDateKey).toBe('2028-03-10');
    expect(feb29Leap.bestCard?.nextBestBuyDateKey).toBe('2028-03-01');

    const mar1AfterLeap = computeCardFloatAdvisor({ cards: [card], today: '2028-03-01' });
    expect(mar1AfterLeap.bestCard?.windowState).toBe('just_opened');
    expect(mar1AfterLeap.bestCard?.dueDateKey).toBe('2028-04-10');
    expect(mar1AfterLeap.bestCard?.floatDays).toBe(40);

    // 30-day April 2026
    const apr30 = computeCardFloatAdvisor({ cards: [card], today: '2026-04-30' });
    expect(apr30.bestCard?.windowState).toBe('closes_today');
    expect(apr30.bestCard?.dueDateKey).toBe('2026-05-10');
    expect(apr30.bestCard?.nextBestBuyDateKey).toBe('2026-05-01');

    const may1 = computeCardFloatAdvisor({ cards: [card], today: '2026-05-01' });
    expect(may1.bestCard?.windowState).toBe('just_opened');
    expect(may1.bestCard?.dueDateKey).toBe('2026-06-10');
    expect(may1.bestCard?.floatDays).toBe(40);
  });

  it('handles dueDay <= closingDay across Dec -> Jan year rollover', () => {
    const card = makeCard({ id: 'dec', closingDay: 25, dueDay: 5 });

    const dec25 = computeCardFloatAdvisor({ cards: [card], today: '2026-12-25' });
    expect(dec25.bestCard?.windowState).toBe('closes_today');
    expect(dec25.bestCard?.dueDateKey).toBe('2027-01-05');
    expect(dec25.bestCard?.floatDays).toBe(11);
    expect(dec25.bestCard?.nextBestBuyDateKey).toBe('2026-12-26');
    expect(dec25.bestCard?.expectedPeakFloatDays).toBe(41); // Dec 26 -> Feb 5

    const dec26 = computeCardFloatAdvisor({ cards: [card], today: '2026-12-26' });
    expect(dec26.bestCard?.windowState).toBe('just_opened');
    expect(dec26.bestCard?.dueDateKey).toBe('2027-02-05');
    expect(dec26.bestCard?.floatDays).toBe(41);

    // Matches resolveCreditCardDueDate directly
    expect(dec26.bestCard?.dueDateKey).toBe(
      toDateKey(resolveCreditCardDueDate('2026-12-26', card)),
    );
  });

  it('applies deterministic tie-break: !isLimitFull -> floatDays desc -> closingDay asc -> cardName -> cardId', () => {
    const cards: CreditCard[] = [
      makeCard({ id: 'z-id', name: 'Alpha', closingDay: 12, dueDay: 20 }),
      makeCard({ id: 'a-id', name: 'Alpha', closingDay: 12, dueDay: 20 }),
      makeCard({ id: 'beta', name: 'Beta', closingDay: 12, dueDay: 20 }),
      makeCard({ id: 'earlier-close', name: 'Zeta', closingDay: 10, dueDay: 20 }),
      makeCard({ id: 'longer-float', name: 'Mid', closingDay: 11, dueDay: 25 }),
      makeCard({ id: 'full-max-float', name: 'FullMax', closingDay: 11, dueDay: 28 }),
    ];

    // On Mar 15:
    // - full-max-float: due Apr 28 (44d) but full limit -> demoted last
    // - longer-float: due Apr 25 (41d) -> 1st
    // - earlier-close: due Apr 20 (36d), closingDay 10 -> 2nd
    // - a-id (Alpha): due Apr 20 (36d), closingDay 12, name Alpha, id 'a-id' -> 3rd
    // - z-id (Alpha): due Apr 20 (36d), closingDay 12, name Alpha, id 'z-id' -> 4th
    // - beta (Beta): due Apr 20 (36d), closingDay 12, name Beta -> 5th
    const result = computeCardFloatAdvisor({
      cards,
      today: '2026-03-15',
      utilizationByCardId: {
        'full-max-float': { utilizationPercent: 100, availableAmount: 0 },
      },
    });

    expect(result.rankedCards.map((c) => c.cardId)).toEqual([
      'longer-float',
      'earlier-close',
      'a-id',
      'z-id',
      'beta',
      'full-max-float',
    ]);
    expect(result.bestCard?.cardId).toBe('longer-float');
    expect(result.allConfiguredLimitsFull).toBe(false);
  });

  it('demotes over-limit cards behind unconfigured-limit cards and picks full card only when all are full', () => {
    const fullByPercent = makeCard({ id: 'full-pct', name: 'FullPct', closingDay: 5, dueDay: 28 });
    const fullByAvail = makeCard({ id: 'full-avail', name: 'FullAvail', closingDay: 6, dueDay: 26 });
    const unconfiguredLimit = makeCard({ id: 'no-limit', name: 'NoLimit', closingDay: 20, dueDay: 25 });

    const withAvailable = computeCardFloatAdvisor({
      cards: [fullByPercent, fullByAvail, unconfiguredLimit],
      today: '2026-03-10',
      utilizationByCardId: {
        'full-pct': { utilizationPercent: 105, availableAmount: -50 },
        'full-avail': { utilizationPercent: 99.5, availableAmount: 0 },
        'no-limit': { utilizationPercent: null, availableAmount: null },
      },
    });

    expect(withAvailable.allConfiguredLimitsFull).toBe(false);
    expect(withAvailable.bestCard?.cardId).toBe('no-limit');
    expect(withAvailable.rankedCards.map((c) => c.cardId)).toEqual([
      'no-limit',
      'full-pct',
      'full-avail',
    ]);

    const allFull = computeCardFloatAdvisor({
      cards: [fullByPercent, fullByAvail],
      today: '2026-03-10',
      utilizationByCardId: {
        'full-pct': { utilizationPercent: 100, availableAmount: 10 },
        'full-avail': { utilizationPercent: 80, availableAmount: -1 },
      },
    });

    expect(allFull.allConfiguredLimitsFull).toBe(true);
    expect(allFull.bestCard?.cardId).toBe('full-pct');
    expect(allFull.rankedCards.every((c) => c.isLimitFull)).toBe(true);
  });

  it('guards utilizationByCardId lookups against prototype keys (__proto__, constructor, toString)', () => {
    const cards: CreditCard[] = [
      makeCard({ id: '__proto__', name: 'ProtoCard', closingDay: 10, dueDay: 25 }),
      makeCard({ id: 'constructor', name: 'ConstructorCard', closingDay: 10, dueDay: 22 }),
      makeCard({ id: 'toString', name: 'ToStringCard', closingDay: 10, dueDay: 20 }),
    ];

    const result = computeCardFloatAdvisor({
      cards,
      today: '2026-03-11',
      utilizationByCardId: {},
    });

    expect(result.rankedCards).toHaveLength(3);
    expect(result.rankedCards.every((c) => c.availableAmount === null && !c.isLimitFull)).toBe(true);
    expect(result.bestCard?.cardId).toBe('__proto__');
  });

  it('preserves calendar dates under TZ=America/Sao_Paulo without UTC shift', () => {
    const card = makeCard({ id: 'br', closingDay: 10, dueDay: 20 });

    const fromDateKey = computeCardFloatAdvisor({
      cards: [card],
      today: '2026-03-11',
    });
    const fromUtcMidnightIso = computeCardFloatAdvisor({
      cards: [card],
      today: '2026-03-11T00:00:00.000Z',
    });
    const fromLocalEarlyMorning = computeCardFloatAdvisor({
      cards: [card],
      today: new Date(2026, 2, 11, 0, 15, 0),
    });

    for (const res of [fromDateKey, fromUtcMidnightIso, fromLocalEarlyMorning]) {
      expect(res.todayKey).toBe('2026-03-11');
      expect(res.bestCard?.windowState).toBe('just_opened');
      expect(res.bestCard?.dueDateKey).toBe('2026-04-20');
      expect(res.bestCard?.floatDays).toBe(40);
    }
  });

  it('meets WCAG AA (>= 4.5:1) contrast for advisor status chips across all 10 palettes', () => {
    for (const scheme of COLOR_SCHEME_LIST) {
      for (const mode of ['light', 'dark'] as const) {
        const isDark = mode === 'dark';
        const palette = { ...scheme[mode], ...scheme.status };
        const pillAlpha = isDark ? 0.18 : 0.12;
        const healthyColor = isDark ? palette.greenDark : palette.green;
        const dangerColor = isDark ? palette.redDark : palette.red;

        const healthyBg = compositeHex(healthyColor, palette.cardBg, pillAlpha);
        const healthyText = ensureBadgeTextTone(healthyColor, healthyBg, isDark);
        expect(getContrastRatio(healthyText, healthyBg)).toBeGreaterThanOrEqual(4.5);

        const dangerBg = compositeHex(dangerColor, palette.cardBg, pillAlpha);
        const dangerText = ensureBadgeTextTone(dangerColor, dangerBg, isDark);
        expect(getContrastRatio(dangerText, dangerBg)).toBeGreaterThanOrEqual(4.5);

        const neutralText = ensureBadgeTextTone(
          palette.textSecondary,
          palette.surface,
          isDark,
        );
        expect(getContrastRatio(neutralText, palette.surface)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('keeps card_advisor.* translation keys identical across pt and en', () => {
    const ptKeys = Object.keys(translations.pt).filter((k) => k.startsWith('card_advisor.')).sort();
    const enKeys = Object.keys(translations.en).filter((k) => k.startsWith('card_advisor.')).sort();
    expect(ptKeys.length).toBeGreaterThan(0);
    expect(ptKeys).toEqual(enKeys);
  });
});
