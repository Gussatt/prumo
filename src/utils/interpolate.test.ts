import { describe, it, expect } from 'vitest';
import { interpolate } from './interpolate';

describe('interpolate', () => {
  it('treats special String.prototype.replace replacement patterns literally', () => {
    expect(interpolate('Total: {amount}', { amount: '$&' })).toBe('Total: $&');
    expect(interpolate('Total: {amount}', { amount: '$$' })).toBe('Total: $$');
    expect(interpolate('Total: {amount}', { amount: "$'" })).toBe("Total: $'");
    expect(interpolate('Total: {amount}', { amount: '$`' })).toBe('Total: $`');
    expect(interpolate('Total: {amount}', { amount: '$1' })).toBe('Total: $1');
    expect(interpolate('Total: {amount}', { amount: '$<amount>' })).toBe('Total: $<amount>');
    expect(interpolate('Total: {amount}', { amount: '$100.00' })).toBe('Total: $100.00');
    expect(interpolate('Paid {amount} at {merchant}', { amount: "$& $$ $' $` $1 $<x> $100.00", merchant: 'Café $1' })).toBe(
      "Paid $& $$ $' $` $1 $<x> $100.00 at Café $1",
    );
  });

  it('replaces repeated placeholders across the template', () => {
    expect(interpolate('{name} + {name} = {total}', { name: 'Pix', total: 2 })).toBe('Pix + Pix = 2');
  });

  it('performs a single pass so placeholders and curly braces inside values are not expanded', () => {
    expect(interpolate('Hello {a} and {b}', { a: '{b}', b: 'world' })).toBe('Hello {b} and world');
    expect(interpolate('Desc: {d}', { d: '{{nested}} }mid{' })).toBe('Desc: {{nested}} }mid{');
    expect(interpolate('{a}{b}', { a: '{b}', b: '{a}' })).toBe('{b}{a}');
  });

  it('handles adjacent distinct placeholders and double-braced templates', () => {
    expect(interpolate('{a}{b}', { a: 'foo', b: 'bar' })).toBe('foobar');
    expect(interpolate('{a}{b}{a}', { a: 'R$', b: 42 })).toBe('R$42R$');
    expect(interpolate('{{a}}', { a: 'ok' })).toBe('{ok}');
  });

  it('handles empty templates and empty vars maps', () => {
    expect(interpolate('', { a: 'value' })).toBe('');
    expect(interpolate('', {})).toBe('');
    expect(interpolate('Sem variáveis aqui', {})).toBe('Sem variáveis aqui');
    expect(interpolate('Olá {name}', {})).toBe('Olá {name}');
  });

  it('preserves unknown and non-word placeholder keys untouched', () => {
    expect(interpolate('Hello {known} and {unknown}', { known: 'Ana' })).toBe(
      'Hello Ana and {unknown}',
    );
    expect(interpolate('{} {a-b} {a b} {"version": 1}', { a: 'x', b: 'y' })).toBe(
      '{} {a-b} {a b} {"version": 1}',
    );
  });

  it('handles Portuguese accented characters directly around placeholders', () => {
    expect(
      interpolate('Cartão "{name}" — caféção{days}ões, próximo: {amount}.', {
        name: 'Ação & Crédito',
        days: 3,
        amount: 'R$ 1.250,90',
      }),
    ).toBe('Cartão "Ação & Crédito" — caféção3ões, próximo: R$ 1.250,90.');
  });

  it('converts numeric values to strings including 0, -0, NaN, Infinity, and negatives', () => {
    expect(interpolate('Day {elapsed} of {total} ({extra})', { elapsed: 0, total: 30, extra: 12.5 })).toBe(
      'Day 0 of 30 (12.5)',
    );
    expect(interpolate('{negZero}|{nan}|{inf}|{neg}', { negZero: -0, nan: Number.NaN, inf: Number.POSITIVE_INFINITY, neg: -7.5 })).toBe(
      '0|NaN|Infinity|-7.5',
    );
  });

  it('ignores prototype keys and works safely with null-prototype and shadowed hasOwnProperty', () => {
    expect(interpolate('{toString} {constructor} {valueOf} {hasOwnProperty} {__proto__}', { name: 'ok' })).toBe(
      '{toString} {constructor} {valueOf} {hasOwnProperty} {__proto__}',
    );

    const nullProto = Object.create(null) as Record<string, string | number>;
    nullProto.name = 'Prumo';
    expect(interpolate('App: {name} ({toString})', nullProto)).toBe('App: Prumo ({toString})');

    expect(interpolate('{hasOwnProperty}:{name}', { hasOwnProperty: 'safe', name: 'yes' })).toBe(
      'safe:yes',
    );
  });
});
