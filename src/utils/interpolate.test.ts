import { describe, expect, it } from 'vitest';
import { interpolate } from './interpolate';

describe('interpolate', () => {
  it('replaces basic placeholders with strings and numbers', () => {
    expect(interpolate('Item {index} of {total}', { index: 2, total: 5 })).toBe(
      'Item 2 of 5',
    );
    expect(interpolate('{count}x {description} · {amount}', {
      count: 0,
      description: 'Café',
      amount: 'R$ 18,50',
    })).toBe('0x Café · R$ 18,50');
  });

  it('treats $&, $$, $\', and $100 literally in replacement values', () => {
    expect(interpolate('Paid {amount} at {merchant}', { amount: '$100', merchant: 'A&B' })).toBe(
      'Paid $100 at A&B',
    );
    expect(interpolate('Note: {text}', { text: '$& $$ $\' $` $1 $99' })).toBe(
      "Note: $& $$ $' $` $1 $99",
    );
  });

  it('preserves missing keys verbatim', () => {
    expect(interpolate('Hello {name}, balance {missing}', { name: 'Ana' })).toBe(
      'Hello Ana, balance {missing}',
    );
    expect(interpolate('{unknown}', {})).toBe('{unknown}');
  });

  it('replaces repeated occurrences of the same placeholder', () => {
    expect(interpolate('{x} + {x} = 2{x}', { x: 'a' })).toBe('a + a = 2a');
    expect(interpolate('{n}/{n}', { n: 3 })).toBe('3/3');
  });

  it('ignores inherited prototype keys such as __proto__, toString, and constructor', () => {
    expect(interpolate('{__proto__} {toString} {constructor}', {})).toBe(
      '{__proto__} {toString} {constructor}',
    );
    const nullProto = Object.assign(Object.create(null) as Record<string, string>, {
      name: 'Prumo',
    });
    expect(interpolate('{name} {toString}', nullProto)).toBe('Prumo {toString}');
  });

  it('performs a single pass without double-substitution', () => {
    expect(
      interpolate('Added: {description} · {amount}', {
        description: '{amount}',
        amount: 'R$ 50,00',
      }),
    ).toBe('Added: {amount} · R$ 50,00');

    expect(
      interpolate('{a} then {b}', {
        a: '{b}',
        b: 'final',
      }),
    ).toBe('{b} then final');
  });
});
