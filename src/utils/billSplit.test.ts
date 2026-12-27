import { describe, it, expect } from 'vitest';
import {
  applySplitNote,
  calculateBillSplit,
  formatSplitNote,
  formatSplitPercent,
  parseSplitPercent,
  stripSplitNote,
} from './billSplit';
import { formatInstallmentDescription, stripInstallmentSuffix } from './installments';

function sumSharesCents(shares: number[]): number {
  return shares.reduce((acc, s) => acc + Math.round(s * 100), 0);
}

describe('billSplit', () => {
  describe('equal split', () => {
    it('splits exact amounts evenly with zero remainder', () => {
      const res = calculateBillSplit({
        total: 150,
        mode: 'equal',
        peopleCount: 3,
      });

      expect(res.valid).toBe(true);
      expect(res.errorCode).toBeNull();
      expect(res.totalAmount).toBe(150);
      expect(res.userShare).toBe(50);
      expect(res.othersTotal).toBe(100);
      expect(res.perOtherShare).toBe(50);
      expect(res.peopleCount).toBe(3);
      expect(res.remainderCents).toBe(0);
      expect(res.shares).toEqual([50, 50, 50]);
      expect(sumSharesCents(res.shares)).toBe(15000);
    });

    it('handles cent-exact remainder splits for 100/3, 10/3, and 100/7', () => {
      const r100_3 = calculateBillSplit({ total: 100, mode: 'equal', peopleCount: 3 });
      expect(r100_3.valid).toBe(true);
      expect(r100_3.remainderCents).toBe(1);
      expect(r100_3.userShare).toBe(33.34);
      expect(r100_3.othersTotal).toBe(66.66);
      expect(r100_3.perOtherShare).toBe(33.33);
      expect(r100_3.shares).toEqual([33.34, 33.33, 33.33]);
      expect(sumSharesCents(r100_3.shares)).toBe(10000);

      const r10_3 = calculateBillSplit({ total: 10, mode: 'equal', peopleCount: 3 });
      expect(r10_3.valid).toBe(true);
      expect(r10_3.remainderCents).toBe(1);
      expect(r10_3.userShare).toBe(3.34);
      expect(r10_3.othersTotal).toBe(6.66);
      expect(r10_3.shares).toEqual([3.34, 3.33, 3.33]);
      expect(sumSharesCents(r10_3.shares)).toBe(1000);

      const r100_7 = calculateBillSplit({ total: 100, mode: 'equal', peopleCount: 7 });
      expect(r100_7.valid).toBe(true);
      expect(r100_7.remainderCents).toBe(4);
      expect(r100_7.userShare).toBe(14.29);
      expect(r100_7.othersTotal).toBe(85.71);
      expect(r100_7.shares).toEqual([14.29, 14.29, 14.29, 14.29, 14.28, 14.28, 14.28]);
      expect(sumSharesCents(r100_7.shares)).toBe(10000);
    });

    it('supports userAbsorbsRemainder: false', () => {
      const r100_3 = calculateBillSplit({
        total: 100,
        mode: 'equal',
        peopleCount: 3,
        userAbsorbsRemainder: false,
      });
      expect(r100_3.valid).toBe(true);
      expect(r100_3.userShare).toBe(33.33);
      expect(r100_3.othersTotal).toBe(66.67);
      expect(r100_3.remainderCents).toBe(1);
      expect(sumSharesCents(r100_3.shares)).toBe(10000);

      const r100_7 = calculateBillSplit({
        total: 100,
        mode: 'equal',
        peopleCount: 7,
        userAbsorbsRemainder: false,
      });
      expect(r100_7.valid).toBe(true);
      expect(r100_7.userShare).toBe(14.28);
      expect(r100_7.othersTotal).toBe(85.72);
      expect(sumSharesCents(r100_7.shares)).toBe(10000);
    });

    it('handles tiny amounts (0.01/2 and 0.02/3) safely', () => {
      const r001_2 = calculateBillSplit({ total: 0.01, mode: 'equal', peopleCount: 2 });
      expect(r001_2.valid).toBe(true);
      expect(r001_2.userShare).toBe(0.01);
      expect(r001_2.othersTotal).toBe(0);
      expect(r001_2.shares).toEqual([0.01, 0]);
      expect(sumSharesCents(r001_2.shares)).toBe(1);

      const r001_2_noAbsorb = calculateBillSplit({
        total: 0.01,
        mode: 'equal',
        peopleCount: 2,
        userAbsorbsRemainder: false,
      });
      expect(r001_2_noAbsorb.valid).toBe(true);
      expect(r001_2_noAbsorb.userShare).toBe(0);
      expect(r001_2_noAbsorb.othersTotal).toBe(0.01);
      expect(r001_2_noAbsorb.perOtherShare).toBe(0.01);

      const r002_3 = calculateBillSplit({ total: 0.02, mode: 'equal', peopleCount: 3 });
      expect(r002_3.valid).toBe(true);
      expect(r002_3.remainderCents).toBe(2);
      expect(r002_3.userShare).toBe(0.01);
      expect(r002_3.othersTotal).toBe(0.01);
      expect(r002_3.shares).toEqual([0.01, 0.01, 0]);
      expect(sumSharesCents(r002_3.shares)).toBe(2);
    });

    it('validates peopleCount (<2, non-integer, >50)', () => {
      const under = calculateBillSplit({ total: 100, mode: 'equal', peopleCount: 1 });
      expect(under.valid).toBe(false);
      expect(under.errorCode).toBe('invalid_people_count');
      expect(under.peopleCount).toBe(2);

      const decimal = calculateBillSplit({ total: 100, mode: 'equal', peopleCount: 2.5 });
      expect(decimal.valid).toBe(false);
      expect(decimal.errorCode).toBe('invalid_people_count');

      const over = calculateBillSplit({ total: 100, mode: 'equal', peopleCount: 51 });
      expect(over.valid).toBe(false);
      expect(over.errorCode).toBe('invalid_people_count');
      expect(over.peopleCount).toBe(50);

      const maxValid = calculateBillSplit({ total: 100, mode: 'equal', peopleCount: 50 });
      expect(maxValid.valid).toBe(true);
      expect(maxValid.errorCode).toBeNull();
      expect(maxValid.userShare).toBe(2);
      expect(maxValid.shares).toHaveLength(50);
    });

    it('rejects zero, negative, NaN, and Infinity totals', () => {
      for (const total of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
        const res = calculateBillSplit({ total, mode: 'equal', peopleCount: 2 });
        expect(res.valid).toBe(false);
        expect(res.errorCode).toBe('invalid_total');
        expect(res.userShare).toBe(0);
      }
    });
  });

  describe('custom amount', () => {
    it('accepts valid custom amounts including exact total', () => {
      const res = calculateBillSplit({
        total: 150,
        mode: 'custom_amount',
        customAmount: 62.5,
      });
      expect(res.valid).toBe(true);
      expect(res.errorCode).toBeNull();
      expect(res.userShare).toBe(62.5);
      expect(res.othersTotal).toBe(87.5);
      expect(res.shares).toEqual([62.5, 87.5]);

      const exactTotal = calculateBillSplit({
        total: 150,
        mode: 'custom_amount',
        customAmount: 150,
      });
      expect(exactTotal.valid).toBe(true);
      expect(exactTotal.userShare).toBe(150);
      expect(exactTotal.othersTotal).toBe(0);
    });

    it('rejects 0, negative, and >total custom amounts', () => {
      const zero = calculateBillSplit({
        total: 150,
        mode: 'custom_amount',
        customAmount: 0,
      });
      expect(zero.valid).toBe(false);
      expect(zero.errorCode).toBe('invalid_custom_amount');

      const neg = calculateBillSplit({
        total: 150,
        mode: 'custom_amount',
        customAmount: -15,
      });
      expect(neg.valid).toBe(false);
      expect(neg.errorCode).toBe('invalid_custom_amount');

      const exceeds = calculateBillSplit({
        total: 150,
        mode: 'custom_amount',
        customAmount: 150.01,
      });
      expect(exceeds.valid).toBe(false);
      expect(exceeds.errorCode).toBe('custom_amount_exceeds_total');
    });
  });

  describe('custom percent', () => {
    it('accepts numeric, EN dot, and PT comma percentages with optional %', () => {
      expect(parseSplitPercent('33,3%')).toBe(33.3);
      expect(parseSplitPercent('33.3%')).toBe(33.3);
      expect(parseSplitPercent(' 40 % ')).toBe(40);
      expect(parseSplitPercent('abc')).toBeNull();

      const r33_pt = calculateBillSplit({
        total: 100,
        mode: 'custom_percent',
        customPercent: '33,3%',
      });
      expect(r33_pt.valid).toBe(true);
      expect(r33_pt.userShare).toBe(33.3);
      expect(r33_pt.othersTotal).toBe(66.7);

      const r33_en = calculateBillSplit({
        total: 100,
        mode: 'custom_percent',
        customPercent: '33.3',
      });
      expect(r33_en.valid).toBe(true);
      expect(r33_en.userShare).toBe(33.3);

      const r50 = calculateBillSplit({
        total: 150,
        mode: 'custom_percent',
        customPercent: '50%',
      });
      expect(r50.valid).toBe(true);
      expect(r50.userShare).toBe(75);
      expect(r50.othersTotal).toBe(75);

      const r100 = calculateBillSplit({
        total: 150,
        mode: 'custom_percent',
        customPercent: 100,
      });
      expect(r100.valid).toBe(true);
      expect(r100.userShare).toBe(150);
      expect(r100.othersTotal).toBe(0);
    });

    it('rejects 0%, negative, >100%, and malformed percentages', () => {
      for (const pct of ['0%', '0', '-10%', '100.1%', 101, '', 'abc', '12,3,4']) {
        const res = calculateBillSplit({
          total: 150,
          mode: 'custom_percent',
          customPercent: pct,
        });
        expect(res.valid).toBe(false);
        expect(res.errorCode).toBe('invalid_percent');
      }
    });
  });

  describe('note formatting, stripping, idempotence, and $-safety', () => {
    it('formats split notes in square brackets for PT and EN across all modes', () => {
      expect(
        formatSplitNote({ mode: 'equal', totalAmount: 150, language: 'pt', peopleCount: 3 })
      ).toBe('[div. 1/3 de R$ 150,00]');
      expect(
        formatSplitNote({ mode: 'equal', totalAmount: 150, language: 'en', peopleCount: 3 })
      ).toBe('[split 1/3 of R$ 150.00]');

      expect(
        formatSplitNote({ mode: 'custom_amount', totalAmount: 150, language: 'pt' })
      ).toBe('[div. R$ 150,00]');
      expect(
        formatSplitNote({ mode: 'custom_amount', totalAmount: 150, language: 'en' })
      ).toBe('[split R$ 150.00]');

      expect(
        formatSplitNote({
          mode: 'custom_percent',
          totalAmount: 150,
          language: 'pt',
          percent: 40,
        })
      ).toBe('[div. 40% de R$ 150,00]');
      expect(
        formatSplitNote({
          mode: 'custom_percent',
          totalAmount: 150,
          language: 'en',
          percent: 40,
        })
      ).toBe('[split 40% of R$ 150.00]');
    });

    it('strips and applies split notes idempotently without touching unrelated brackets', () => {
      const note1 = formatSplitNote({
        mode: 'equal',
        totalAmount: 100,
        language: 'pt',
        peopleCount: 2,
      });
      const note2 = formatSplitNote({
        mode: 'custom_percent',
        totalAmount: 200,
        language: 'en',
        percent: 25,
      });

      const appliedOnce = applySplitNote('Jantar', note1);
      expect(appliedOnce).toBe('Jantar [div. 1/2 de R$ 100,00]');

      // Re-applying replaces the existing marker cleanly instead of doubling
      const appliedTwice = applySplitNote(appliedOnce, note1);
      expect(appliedTwice).toBe('Jantar [div. 1/2 de R$ 100,00]');

      const replacedMode = applySplitNote(appliedOnce, note2);
      expect(replacedMode).toBe('Jantar [split 25% of R$ 200.00]');

      expect(stripSplitNote('Jantar [div. 1/2 de R$ 100,00]')).toBe('Jantar');
      expect(stripSplitNote('[split R$ 150.00]')).toBe('');
      expect(stripSplitNote('Mercado [urgente] [div. R$ 50,00]')).toBe('Mercado [urgente]');
    });

    it('does NOT get stripped by stripInstallmentSuffix', () => {
      const withSplit = applySplitNote(
        'Restaurante',
        formatSplitNote({ mode: 'equal', totalAmount: 150, language: 'pt', peopleCount: 3 })
      );
      expect(withSplit).toBe('Restaurante [div. 1/3 de R$ 150,00]');
      expect(stripInstallmentSuffix(withSplit)).toBe('Restaurante [div. 1/3 de R$ 150,00]');

      // Also preserves split note when an installment suffix (1/2) follows it
      const withSplitAndInstallment = `${withSplit} (1/2)`;
      expect(stripInstallmentSuffix(withSplitAndInstallment)).toBe(
        'Restaurante [div. 1/3 de R$ 150,00]'
      );
    });

    it('is $-safe with R$ 100,00 and $& in description or note', () => {
      const note = formatSplitNote({
        mode: 'equal',
        totalAmount: 100,
        language: 'pt',
        peopleCount: 2,
      });
      expect(note).toBe('[div. 1/2 de R$ 100,00]');

      const descWithSpecial = 'Loja $& R$ 100,00';
      const combined = applySplitNote(descWithSpecial, note);
      expect(combined).toBe('Loja $& R$ 100,00 [div. 1/2 de R$ 100,00]');

      const noteWithDollarAmp = '[split $& R$ 100.00]';
      expect(applySplitNote('Dinner', noteWithDollarAmp)).toBe('Dinner [split $& R$ 100.00]');
      expect(applySplitNote('Dinner [div. 1/2 de R$ 50,00]', noteWithDollarAmp)).toBe(
        'Dinner [split $& R$ 100.00]'
      );

      const noteWithTokens = '[split $1 $$ $& R$ 100.00]';
      expect(applySplitNote('Shop $1 $$', noteWithTokens)).toBe(
        'Shop $1 $$ [split $1 $$ $& R$ 100.00]'
      );
      expect(applySplitNote('Shop $1 $$ [split $& R$ 50.00]', noteWithTokens)).toBe(
        'Shop $1 $$ [split $1 $$ $& R$ 100.00]'
      );
    });

    it('preserves unrelated bracket text and false-positive words, and handles NBSP/multiple notes', () => {
      expect(stripSplitNote('Amazon [Prime] [div. 1/2 de R$ 100,00]')).toBe('Amazon [Prime]');
      expect(stripSplitNote('[Amazon [Prime]] [split 50% of R$ 100.00]')).toBe(
        '[Amazon [Prime]]'
      );
      expect(stripSplitNote('Buy [split pea soup]')).toBe('Buy [split pea soup]');
      expect(stripSplitNote('Office [split AC]')).toBe('Office [split AC]');
      expect(stripSplitNote('Dividends [div. payment]')).toBe('Dividends [div. payment]');
      expect(stripSplitNote('Dinner [div. 1/2 de R$\u00a0100,00]')).toBe('Dinner');
      expect(
        stripSplitNote('Bar [div. 1/2 de R$ 50,00] [split 50% of R$ 100.00]')
      ).toBe('Bar');
    });

    it('keeps installment suffix at the end when re-splitting an existing installment description', () => {
      const existing = 'Jantar [div. 1/3 de R$ 150,00] (1/3)';
      const newNote = formatSplitNote({
        mode: 'equal',
        totalAmount: 120,
        language: 'pt',
        peopleCount: 2,
      });
      const updated = formatInstallmentDescription(
        applySplitNote(stripInstallmentSuffix(existing), newNote),
        1,
        3
      );
      expect(updated).toBe('Jantar [div. 1/2 de R$ 120,00] (1/3)');
    });
  });

  describe('adversarial bounds & invariants', () => {
    it('maintains sum(shares) === totalCents across totals and people 2..50', () => {
      const totals = [0.01, 0.02, 0.07, 1, 9.99, 10, 33.33, 99.99, 100, 1234.57];
      for (const total of totals) {
        const totalCents = Math.round(total * 100);
        for (const userAbsorbsRemainder of [true, false]) {
          for (let people = 2; people <= 50; people++) {
            const res = calculateBillSplit({
              total,
              mode: 'equal',
              peopleCount: people,
              userAbsorbsRemainder,
            });
            expect(res.valid).toBe(true);
            expect(res.shares).toHaveLength(people);
            expect(sumSharesCents(res.shares)).toBe(totalCents);
            expect(Math.round(res.userShare * 100) + Math.round(res.othersTotal * 100)).toBe(
              totalCents
            );
          }
        }
      }
    });

    it('rejects -0, -5, 0.001, NaN, +/-Infinity, 1e16, and 1e308 totals', () => {
      for (const total of [
        -0,
        -5,
        0.001,
        0.004,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        1e16,
        1e308,
      ]) {
        const res = calculateBillSplit({ total, mode: 'equal', peopleCount: 2 });
        expect(res.valid).toBe(false);
        expect(res.errorCode).toBe('invalid_total');
        expect(res.totalAmount).toBe(0);
        expect(res.userShare).toBe(0);
        expect(res.shares).toEqual([]);
        expect(Number.isFinite(res.remainderCents)).toBe(true);
      }
    });

    it('rejects NaN, +/-Infinity, 0, and negative peopleCount', () => {
      for (const peopleCount of [
        0,
        -3,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
      ]) {
        const res = calculateBillSplit({ total: 100, mode: 'equal', peopleCount });
        expect(res.valid).toBe(false);
        expect(res.errorCode).toBe('invalid_people_count');
        expect(res.peopleCount).toBe(2);
      }
    });

    it('rejects NaN, +/-Infinity, 0.001, 1e16, and 1e308 custom amounts', () => {
      for (const customAmount of [
        0.001,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        1e16,
        1e308,
      ]) {
        const res = calculateBillSplit({
          total: 100,
          mode: 'custom_amount',
          customAmount,
        });
        expect(res.valid).toBe(false);
        expect(res.errorCode).toBe('invalid_custom_amount');
      }
    });

    it('handles custom_percent parsing edge cases and locale formatting', () => {
      expect(parseSplitPercent('33,33%')).toBe(33.33);
      expect(parseSplitPercent('33.33%')).toBe(33.33);
      expect(parseSplitPercent('\u00a050\u00a0%\u00a0')).toBe(50);
      expect(parseSplitPercent('.5%')).toBe(0.5);
      expect(parseSplitPercent(',5%')).toBe(0.5);
      expect(parseSplitPercent('50.')).toBe(50);
      expect(parseSplitPercent('50,')).toBe(50);
      expect(parseSplitPercent('+50%')).toBe(50);

      for (const bad of [
        undefined,
        null,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        '',
        '   ',
        '%',
        '.',
        ',',
        '-',
        '+',
        '1.000,5%',
        '1,000.5%',
        '1 000%',
        '1.2.3%',
        '12,3,4%',
        '1e2%',
        '100%%',
      ]) {
        expect(parseSplitPercent(bad)).toBeNull();
      }

      expect(formatSplitPercent(33.33, 'pt')).toBe('33,33%');
      expect(formatSplitPercent(33.33, 'en')).toBe('33.33%');
      expect(formatSplitPercent('50,00%', 'pt')).toBe('50%');
    });

    it('handles userShare rounding to 0 cents in custom_percent and high-value totals safely', () => {
      const tinyPct = calculateBillSplit({
        total: 0.01,
        mode: 'custom_percent',
        customPercent: '1%',
      });
      expect(tinyPct.valid).toBe(true);
      expect(tinyPct.userShare).toBe(0);
      expect(tinyPct.othersTotal).toBe(0.01);
      expect(sumSharesCents(tinyPct.shares)).toBe(1);

      const subCentPct = calculateBillSplit({
        total: 100,
        mode: 'custom_percent',
        customPercent: '0,004%',
      });
      expect(subCentPct.valid).toBe(true);
      expect(subCentPct.userShare).toBe(0);
      expect(subCentPct.othersTotal).toBe(100);
      expect(sumSharesCents(subCentPct.shares)).toBe(10000);

      // Exercises overflow-safe branch where totalCents * 100 > Number.MAX_SAFE_INTEGER
      const largeTotal = calculateBillSplit({
        total: 1e13,
        mode: 'custom_percent',
        customPercent: 100,
      });
      expect(largeTotal.valid).toBe(true);
      expect(largeTotal.userShare).toBe(1e13);
      expect(largeTotal.othersTotal).toBe(0);
    });
  });
});
