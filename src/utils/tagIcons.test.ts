import { describe, expect, it } from 'vitest';
import {
  TAG_ICONS_CONFIG_KEY,
  TAG_ICON_IDS,
  TAG_ICON_ID_SET,
  parseTagIconsConfig,
  resolveTagIconId,
  serializeTagIconsConfig,
  type TagIconId,
} from './tagIcons';

describe('tagIcons config helpers', () => {
  it('uses the expected config key and exposes 24 unique allowlisted icon IDs', () => {
    expect(TAG_ICONS_CONFIG_KEY).toBe('tag_icons_v1');
    expect(TAG_ICON_IDS).toHaveLength(24);
    expect(TAG_ICON_ID_SET.size).toBe(24);
    for (const id of TAG_ICON_IDS) {
      expect(TAG_ICON_ID_SET.has(id)).toBe(true);
    }
  });

  it('round-trips valid maps through serialize and parse with sorted keys', () => {
    const input: Record<string, TagIconId> = {
      'tag-work': 'briefcase',
      'tag-coffee': 'coffee',
      'tag-home': 'home',
      'tag-games': 'gamepad-2',
    };

    const serialized = serializeTagIconsConfig(input);
    expect(serialized).toBe(
      JSON.stringify({
        'tag-coffee': 'coffee',
        'tag-games': 'gamepad-2',
        'tag-home': 'home',
        'tag-work': 'briefcase',
      }),
    );

    const parsed = parseTagIconsConfig(serialized);
    expect(parsed).toEqual(input);
    expect(resolveTagIconId(parsed, 'tag-coffee')).toBe('coffee');
    expect(resolveTagIconId(parsed, 'tag-games')).toBe('gamepad-2');
    expect(resolveTagIconId(parsed, 'tag-missing')).toBeNull();
  });

  it('returns empty object for malformed JSON and non-object JSON inputs', () => {
    expect(parseTagIconsConfig(null)).toEqual({});
    expect(parseTagIconsConfig(undefined)).toEqual({});
    expect(parseTagIconsConfig('')).toEqual({});
    expect(parseTagIconsConfig('not-json')).toEqual({});
    expect(parseTagIconsConfig('{"tag-a":')).toEqual({});
    expect(parseTagIconsConfig('[]')).toEqual({});
    expect(parseTagIconsConfig('["coffee"]')).toEqual({});
    expect(parseTagIconsConfig('123')).toEqual({});
    expect(parseTagIconsConfig('"coffee"')).toEqual({});
    expect(parseTagIconsConfig('true')).toEqual({});
    expect(parseTagIconsConfig('null')).toEqual({});

    expect(serializeTagIconsConfig(null as unknown as Record<string, TagIconId>)).toBe('{}');
    expect(serializeTagIconsConfig([] as unknown as Record<string, TagIconId>)).toBe('{}');
  });

  it('ignores prototype-polluting keys in parse, serialize, and resolveTagIconId', () => {
    const raw =
      '{"__proto__":"coffee","constructor":"home","prototype":"car","tag-safe":"utensils"}';
    const parsed = parseTagIconsConfig(raw);

    expect(parsed).toEqual({ 'tag-safe': 'utensils' });
    expect(Object.prototype.hasOwnProperty.call(parsed, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(parsed, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(parsed, 'prototype')).toBe(false);
    expect(parsed.constructor).toBe(Object);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const unsafeMap: Record<string, TagIconId> = Object.create(null);
    unsafeMap['__proto__'] = 'coffee';
    unsafeMap['constructor'] = 'home';
    unsafeMap['prototype'] = 'car';
    unsafeMap['tag-ok'] = 'gift';

    expect(serializeTagIconsConfig(unsafeMap)).toBe('{"tag-ok":"gift"}');
    expect(resolveTagIconId(unsafeMap, '__proto__')).toBeNull();
    expect(resolveTagIconId(unsafeMap, 'constructor')).toBeNull();
    expect(resolveTagIconId(unsafeMap, 'prototype')).toBeNull();
    expect(resolveTagIconId(unsafeMap, 'toString')).toBeNull();
    expect(resolveTagIconId(unsafeMap, 'tag-ok')).toBe('gift');
  });

  it('filters invalid icon IDs and blank tag IDs strictly', () => {
    const raw = JSON.stringify({
      'tag-valid': 'heart-pulse',
      'tag-unknown': 'rocket',
      'tag-upper': 'Coffee',
      'tag-padded': ' coffee ',
      'tag-empty': '',
      'tag-number': 42,
      'tag-bool': true,
      'tag-null': null,
      'tag-obj': { id: 'coffee' },
      'tag-arr': ['coffee'],
      '': 'coffee',
      '   ': 'home',
    });

    expect(parseTagIconsConfig(raw)).toEqual({ 'tag-valid': 'heart-pulse' });

    const serialized = serializeTagIconsConfig({
      'tag-valid': 'paw-print',
      'tag-unknown': 'non-existent',
      'tag-null': null,
      'tag-undef': undefined,
      '   ': 'coffee',
      '': 'home',
    });
    expect(serialized).toBe('{"tag-valid":"paw-print"}');

    expect(resolveTagIconId({ 'tag-bad': 'not-an-icon' }, 'tag-bad')).toBeNull();
    expect(resolveTagIconId({ 'tag-valid': 'coffee' }, '')).toBeNull();
    expect(resolveTagIconId({ 'tag-valid': 'coffee' }, '   ')).toBeNull();
    expect(resolveTagIconId({ 'tag-valid': 'coffee' }, null)).toBeNull();
    expect(resolveTagIconId(null, 'tag-valid')).toBeNull();
  });

  it('supports deleting and unsetting an entry cleanly', () => {
    const map: Record<string, TagIconId | null | undefined> = {
      'tag-food': 'utensils',
      'tag-health': 'pill',
    };

    delete map['tag-food'];
    expect(resolveTagIconId(map, 'tag-food')).toBeNull();
    expect(serializeTagIconsConfig(map)).toBe('{"tag-health":"pill"}');

    map['tag-health'] = null;
    expect(resolveTagIconId(map, 'tag-health')).toBeNull();
    expect(serializeTagIconsConfig(map)).toBe('{}');

    const roundTripped = parseTagIconsConfig(serializeTagIconsConfig(map));
    expect(roundTripped).toEqual({});
  });
});
