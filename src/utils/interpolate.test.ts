import { describe, it, expect } from 'vitest';
import { interpolate } from './interpolate';

describe('interpolate', () => {
  it('treats special String.prototype.replace replacement patterns literally', () => {
    expect(interpolate('Total: {amount}', { amount: '$&' })).toBe('Total: $&');
    expect(interpolate('Total: {amount}', { amount: '$$' })).toBe('Total: $$');
    expect(interpolate('Total: {amount}', { amount: "$'" })).toBe("Total: $'");
    expect(interpolate('Total: {amount}', { amount: '$`' })).toBe('Total: $`');
    expect(interpolate('Total: {amount}', { amount: '$1' })).toBe('Total: $1');
    expect(interpolate('Total: {amount}', { amount: '$100.00' })).toBe('Total: $100.00');
    expect(interpolate('Paid {amount} at {merchant}', { amount: "$& $$ $' $` $1 $100.00", merchant: 'Café $1' })).toBe(
      "Paid $& $$ $' $` $1 $100.00 at Café $1",
    );
  });

  it('replaces repeated placeholders across the template', () => {
    expect(interpolate('{name} + {name} = {total}', { name: 'Pix', total: 2 })).toBe('Pix + Pix = 2');
  });

  it('performs a single pass so placeholders inside values are not expanded', () => {
    expect(interpolate('Hello {a} and {b}', { a: '{b}', b: 'world' })).toBe('Hello {b} and world');
  });

  it('preserves unknown placeholder keys untouched', () => {
    expect(interpolate('Hello {known} and {unknown}', { known: 'Ana' })).toBe(
      'Hello Ana and {unknown}',
    );
  });

  it('converts numeric values to strings including zero', () => {
    expect(interpolate('Day {elapsed} of {total} ({extra})', { elapsed: 0, total: 30, extra: 12.5 })).toBe(
      'Day 0 of 30 (12.5)',
    );
  });

  it('ignores prototype keys like toString and constructor', () => {
    expect(interpolate('{toString} {constructor} {valueOf} {hasOwnProperty}', { name: 'ok' })).toBe(
      '{toString} {constructor} {valueOf} {hasOwnProperty}',
    );
  });
});
