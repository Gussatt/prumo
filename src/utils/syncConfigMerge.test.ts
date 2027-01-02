import { describe, expect, it } from 'vitest';
import {
  AI_CHAT_HISTORY_MAX_SERIALIZED_BYTES,
  AI_CHAT_HISTORY_MAX_THREADS,
  AI_CHAT_HISTORY_MAX_TOMBSTONES,
} from './aiChatHistory';
import {
  LOCAL_ONLY_CONFIG_KEYS,
  MERGEABLE_CONFIG_KEYS,
  mergeConfigBlobValue,
} from './syncConfigMerge';

describe('mergeConfigBlobValue', () => {
  it('exposes the 9 mergeable config keys and keeps prumo_ai_chat_active_id_v1 local-only', () => {
    expect(Array.from(MERGEABLE_CONFIG_KEYS).sort()).toEqual([
      'confirmed_bills_v1',
      'credit_card_limits_v1',
      'dismissed_subscriptions_v1',
      'ignored_duplicates_v1',
      'prumo_ai_chat_history_v1',
      'quick_templates_v1',
      'savings_goals_v1',
      'tag_budgets_v1',
      'tag_icons_v1',
    ]);
    expect(LOCAL_ONLY_CONFIG_KEYS.has('prumo_ai_chat_active_id_v1')).toBe(true);
    expect(LOCAL_ONLY_CONFIG_KEYS.has('pluggy_auto_sync_last_at_v1')).toBe(true);
    expect(LOCAL_ONLY_CONFIG_KEYS.has('pluggy_auto_sync_last_summary_v1')).toBe(true);
    expect(MERGEABLE_CONFIG_KEYS.has('prumo_ai_chat_active_id_v1')).toBe(false);
    expect(LOCAL_ONLY_CONFIG_KEYS.has('prumo_ai_chat_history_v1')).toBe(false);
  });

  it('returns null for non-mergeable keys, empty strings, null/undefined, or malformed JSON', () => {
    expect(mergeConfigBlobValue('unknown_key', '{"a":1}', '{"b":2}', true)).toBeNull();
    expect(mergeConfigBlobValue('tag_budgets_v1', null, '{"a":1}', true)).toBeNull();
    expect(mergeConfigBlobValue('tag_budgets_v1', undefined, '{"a":1}', true)).toBeNull();
    expect(mergeConfigBlobValue('tag_budgets_v1', '', '{"a":1}', true)).toBeNull();
    expect(mergeConfigBlobValue('tag_budgets_v1', '{"a":1}', '   ', true)).toBeNull();
    expect(mergeConfigBlobValue('tag_budgets_v1', '{bad json', '{"a":1}', true)).toBeNull();
    expect(mergeConfigBlobValue('tag_budgets_v1', '{"a":1}', '{bad json', true)).toBeNull();
    expect(mergeConfigBlobValue('tag_budgets_v1', '[]', '{"a":1}', true)).toBeNull();
    expect(mergeConfigBlobValue('savings_goals_v1', '{}', '[]', true)).toBeNull();
    expect(mergeConfigBlobValue('ignored_duplicates_v1', '[1,2]', '["a"]', true)).toBeNull();
  });

  it('unions object map blobs (tag_budgets_v1, confirmed_bills_v1, credit_card_limits_v1) and respects preferRemoteOnConflict', () => {
    const localRaw = JSON.stringify({ food: 500, transport: 200 });
    const remoteRaw = JSON.stringify({ food: 650, health: 300 });

    const preferRemote = mergeConfigBlobValue('tag_budgets_v1', localRaw, remoteRaw, true);
    expect(JSON.parse(preferRemote!)).toEqual({ food: 650, health: 300, transport: 200 });

    const preferLocal = mergeConfigBlobValue('tag_budgets_v1', localRaw, remoteRaw, false);
    expect(JSON.parse(preferLocal!)).toEqual({ food: 500, health: 300, transport: 200 });

    const billsMerged = mergeConfigBlobValue(
      'confirmed_bills_v1',
      JSON.stringify({ 'bill-1': '2026-06-01' }),
      JSON.stringify({ 'bill-2': '2026-06-02' }),
      true
    );
    expect(JSON.parse(billsMerged!)).toEqual({
      'bill-1': '2026-06-01',
      'bill-2': '2026-06-02',
    });

    const limitsMerged = mergeConfigBlobValue(
      'credit_card_limits_v1',
      JSON.stringify({ 'card-a': 3000 }),
      JSON.stringify({ 'card-b': 5000 }),
      true
    );
    expect(JSON.parse(limitsMerged!)).toEqual({ 'card-a': 3000, 'card-b': 5000 });
  });

  it('strips prototype-polluting keys from object maps safely', () => {
    const localRaw = '{"__proto__":{"polluted":true},"constructor":"bad","prototype":"bad","safeLocal":10}';
    const remoteRaw = '{"__proto__":{"evil":true},"safeRemote":20}';

    const merged = mergeConfigBlobValue('tag_budgets_v1', localRaw, remoteRaw, true);
    expect(merged).not.toBeNull();
    const parsed = JSON.parse(merged!) as Record<string, unknown>;
    expect(parsed).toEqual({ safeRemote: 20, safeLocal: 10 });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).evil).toBeUndefined();
  });

  it('unions tag_icons_v1 object maps and strips prototype-polluting keys', () => {
    const localRaw =
      '{"__proto__":"coffee","constructor":"home","prototype":"car","food":"utensils","shared":"car"}';
    const remoteRaw = '{"__proto__":"gift","health":"pill","shared":"bus"}';

    const preferRemote = mergeConfigBlobValue('tag_icons_v1', localRaw, remoteRaw, true);
    expect(preferRemote).not.toBeNull();
    expect(JSON.parse(preferRemote!)).toEqual({
      food: 'utensils',
      health: 'pill',
      shared: 'bus',
    });

    const preferLocal = mergeConfigBlobValue('tag_icons_v1', localRaw, remoteRaw, false);
    expect(preferLocal).not.toBeNull();
    expect(JSON.parse(preferLocal!)).toEqual({
      food: 'utensils',
      health: 'pill',
      shared: 'car',
    });

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('falls back to null (LWW) for non-object or malformed tag_icons_v1 JSON', () => {
    expect(mergeConfigBlobValue('tag_icons_v1', '[]', '{"food":"utensils"}', true)).toBeNull();
    expect(mergeConfigBlobValue('tag_icons_v1', '{"food":"utensils"}', 'null', false)).toBeNull();
    expect(mergeConfigBlobValue('tag_icons_v1', '123', '{"food":"utensils"}', true)).toBeNull();
    expect(mergeConfigBlobValue('tag_icons_v1', '"coffee"', '{"food":"utensils"}', true)).toBeNull();
    expect(mergeConfigBlobValue('tag_icons_v1', '{bad', '{"food":"utensils"}', true)).toBeNull();
    expect(mergeConfigBlobValue('tag_icons_v1', '', '{"food":"utensils"}', true)).toBeNull();
  });

  it('documents pure key-union behavior: an icon cleared on one device resurrects if still present on the other', () => {
    const localAfterClear = '{}';
    const remoteStillHasIcon = '{"food":"utensils"}';
    expect(mergeConfigBlobValue('tag_icons_v1', localAfterClear, remoteStillHasIcon, false)).toBe(
      '{"food":"utensils"}',
    );
  });

  it('unions arrays of objects by id (savings_goals_v1, quick_templates_v1) using updatedAt or preferRemoteOnConflict', () => {
    const localGoals = JSON.stringify([
      { id: 'g1', name: 'Emergency Local Newer', target: 10000, updatedAt: '2026-06-02T12:00:00.000Z' },
      { id: 'g2', name: 'Local Only', target: 2000, updatedAt: '2026-06-01T10:00:00.000Z' },
      { id: 'g3', name: 'No Timestamp Local', target: 500 },
    ]);
    const remoteGoals = JSON.stringify([
      { id: 'g1', name: 'Emergency Remote Older', target: 8000, updatedAt: '2026-06-01T12:00:00.000Z' },
      { id: 'g3', name: 'No Timestamp Remote', target: 600 },
      { id: 'g4', name: 'Remote Only', target: 4000, updatedAt: '2026-06-01T11:00:00.000Z' },
    ]);

    const mergedPreferRemote = mergeConfigBlobValue('savings_goals_v1', localGoals, remoteGoals, true);
    expect(JSON.parse(mergedPreferRemote!)).toEqual([
      { id: 'g1', name: 'Emergency Local Newer', target: 10000, updatedAt: '2026-06-02T12:00:00.000Z' },
      { id: 'g3', name: 'No Timestamp Remote', target: 600 },
      { id: 'g4', name: 'Remote Only', target: 4000, updatedAt: '2026-06-01T11:00:00.000Z' },
      { id: 'g2', name: 'Local Only', target: 2000, updatedAt: '2026-06-01T10:00:00.000Z' },
    ]);

    const mergedPreferLocal = mergeConfigBlobValue('quick_templates_v1', localGoals, remoteGoals, false);
    const parsedLocalPref = JSON.parse(mergedPreferLocal!) as Array<{ id: string; name: string }>;
    expect(parsedLocalPref.find((x) => x.id === 'g1')?.name).toBe('Emergency Local Newer');
    expect(parsedLocalPref.find((x) => x.id === 'g3')?.name).toBe('No Timestamp Local');
  });

  it('returns null for id-object arrays containing malformed items without string id', () => {
    expect(
      mergeConfigBlobValue(
        'savings_goals_v1',
        JSON.stringify([{ name: 'missing-id' }]),
        JSON.stringify([{ id: 'g1', name: 'valid' }]),
        true
      )
    ).toBeNull();
  });

  it('unions string arrays (ignored_duplicates_v1, dismissed_subscriptions_v1) deterministically without duplicates', () => {
    const localRaw = JSON.stringify(['sub-b', 'sub-c', 'sub-b']);
    const remoteRaw = JSON.stringify(['sub-a', 'sub-b']);

    const mergedDupes = mergeConfigBlobValue('ignored_duplicates_v1', localRaw, remoteRaw, true);
    expect(JSON.parse(mergedDupes!)).toEqual(['sub-a', 'sub-b', 'sub-c']);

    const mergedSubs = mergeConfigBlobValue('dismissed_subscriptions_v1', localRaw, remoteRaw, false);
    expect(JSON.parse(mergedSubs!)).toEqual(['sub-a', 'sub-b', 'sub-c']);
  });

  it('falls back to preferRemoteOnConflict when updatedAt is invalid or tied in id-object arrays', () => {
    const localGoals = JSON.stringify([
      { id: 'g-invalid', name: 'Local Invalid Date', updatedAt: 'not-a-date' },
      { id: 'g-tied', name: 'Local Tied', updatedAt: '2026-06-01T12:00:00.000Z' },
    ]);
    const remoteGoals = JSON.stringify([
      { id: 'g-invalid', name: 'Remote Valid Date', updatedAt: '2026-06-01T12:00:00.000Z' },
      { id: 'g-tied', name: 'Remote Tied', updatedAt: '2026-06-01T12:00:00.000Z' },
    ]);

    const preferRemote = JSON.parse(
      mergeConfigBlobValue('savings_goals_v1', localGoals, remoteGoals, true)!
    ) as Array<{ id: string; name: string }>;
    expect(preferRemote.find((x) => x.id === 'g-invalid')?.name).toBe('Remote Valid Date');
    expect(preferRemote.find((x) => x.id === 'g-tied')?.name).toBe('Remote Tied');

    const preferLocal = JSON.parse(
      mergeConfigBlobValue('savings_goals_v1', localGoals, remoteGoals, false)!
    ) as Array<{ id: string; name: string }>;
    expect(preferLocal.find((x) => x.id === 'g-invalid')?.name).toBe('Local Invalid Date');
    expect(preferLocal.find((x) => x.id === 'g-tied')?.name).toBe('Local Tied');
  });

  it('returns null for mismatched JSON primitive/null types', () => {
    expect(mergeConfigBlobValue('tag_budgets_v1', 'null', '{"a":1}', true)).toBeNull();
    expect(mergeConfigBlobValue('tag_budgets_v1', '"string"', '{"a":1}', true)).toBeNull();
    expect(mergeConfigBlobValue('savings_goals_v1', '123', '[]', true)).toBeNull();
    expect(mergeConfigBlobValue('dismissed_subscriptions_v1', '{}', '["a"]', true)).toBeNull();
  });

  it('prefers tombstones on exact timestamp ties and compares effectiveTimestamp using deletedAt', () => {
    const localHistory = JSON.stringify([
      {
        id: 'c-tie-local-del',
        title: '',
        updatedAt: '2026-06-02T12:00:00.000Z',
        deletedAt: '2026-06-02T12:00:00.000Z',
        messages: [],
      },
      {
        id: 'c-tie-remote-del',
        title: 'Still active locally',
        updatedAt: '2026-06-02T12:00:00.000Z',
        messages: [{ id: 'm1' }],
      },
      {
        id: 'c-del-newer',
        title: 'Edited earlier',
        updatedAt: '2026-06-02T10:00:00.000Z',
        messages: [{ id: 'm1' }],
      },
    ]);
    const remoteHistory = JSON.stringify([
      {
        id: 'c-tie-local-del',
        title: 'Still active remotely',
        updatedAt: '2026-06-02T12:00:00.000Z',
        messages: [{ id: 'm1' }],
      },
      {
        id: 'c-tie-remote-del',
        title: '',
        updatedAt: '2026-06-02T12:00:00.000Z',
        deletedAt: '2026-06-02T12:00:00.000Z',
        messages: [],
      },
      {
        id: 'c-del-newer',
        title: '',
        updatedAt: '2026-06-02T09:00:00.000Z',
        deletedAt: '2026-06-02T11:00:00.000Z',
        messages: [],
      },
    ]);

    const preferRemote = JSON.parse(
      mergeConfigBlobValue('prumo_ai_chat_history_v1', localHistory, remoteHistory, true)!
    ) as Array<{ id: string; deletedAt?: string }>;
    expect(preferRemote.find((x) => x.id === 'c-tie-local-del')?.deletedAt).toBe(
      '2026-06-02T12:00:00.000Z'
    );
    expect(preferRemote.find((x) => x.id === 'c-tie-remote-del')?.deletedAt).toBe(
      '2026-06-02T12:00:00.000Z'
    );
    expect(preferRemote.find((x) => x.id === 'c-del-newer')?.deletedAt).toBe(
      '2026-06-02T11:00:00.000Z'
    );

    const preferLocal = JSON.parse(
      mergeConfigBlobValue('prumo_ai_chat_history_v1', localHistory, remoteHistory, false)!
    ) as Array<{ id: string; deletedAt?: string }>;
    expect(preferLocal.find((x) => x.id === 'c-tie-local-del')?.deletedAt).toBe(
      '2026-06-02T12:00:00.000Z'
    );
    expect(preferLocal.find((x) => x.id === 'c-tie-remote-del')?.deletedAt).toBe(
      '2026-06-02T12:00:00.000Z'
    );
    expect(preferLocal.find((x) => x.id === 'c-del-newer')?.deletedAt).toBe(
      '2026-06-02T11:00:00.000Z'
    );
  });

  it('filters prototype-polluting ids from id-object arrays', () => {
    const localRaw = JSON.stringify([
      { id: '__proto__', updatedAt: '2026-06-02T12:00:00.000Z' },
      { id: 'constructor', updatedAt: '2026-06-02T12:00:00.000Z' },
      { id: 'safe-local', updatedAt: '2026-06-02T12:00:00.000Z' },
    ]);
    const remoteRaw = JSON.stringify([
      { id: 'prototype', updatedAt: '2026-06-02T12:00:00.000Z' },
      { id: 'safe-remote', updatedAt: '2026-06-02T12:00:00.000Z' },
    ]);

    const merged = mergeConfigBlobValue('prumo_ai_chat_history_v1', localRaw, remoteRaw, true);
    expect(merged).not.toBeNull();
    const parsed = JSON.parse(merged!) as Array<{ id: string }>;
    expect(parsed.map((item) => item.id).sort()).toEqual(['safe-local', 'safe-remote']);
  });

  it('ignores non-string, empty, whitespace, and unparseable deletedAt when breaking ties', () => {
    const localRaw = JSON.stringify([
      { id: 'c-false', updatedAt: '2026-06-02T12:00:00.000Z', deletedAt: false, title: 'active' },
      { id: 'c-empty', updatedAt: '2026-06-02T12:00:00.000Z', deletedAt: '', title: 'active' },
      { id: 'c-space', updatedAt: '2026-06-02T12:00:00.000Z', deletedAt: '   ', title: 'active' },
      { id: 'c-num', updatedAt: '2026-06-02T12:00:00.000Z', deletedAt: 123, title: 'active' },
      { id: 'c-bad', updatedAt: '2026-06-02T12:00:00.000Z', deletedAt: 'not-a-date', title: 'bad' },
    ]);
    const remoteRaw = JSON.stringify([
      { id: 'c-false', updatedAt: '2026-06-02T12:00:00.000Z', title: 'remote-active' },
      { id: 'c-empty', updatedAt: '2026-06-02T12:00:00.000Z', title: 'remote-active' },
      { id: 'c-space', updatedAt: '2026-06-02T12:00:00.000Z', title: 'remote-active' },
      { id: 'c-num', updatedAt: '2026-06-02T12:00:00.000Z', title: 'remote-active' },
      { id: 'c-bad', updatedAt: '2026-06-02T12:00:00.000Z', title: 'remote-active' },
    ]);

    const mergedPreferRemote = JSON.parse(
      mergeConfigBlobValue('prumo_ai_chat_history_v1', localRaw, remoteRaw, true)!
    ) as Array<{ id: string; title: string }>;
    for (const item of mergedPreferRemote) {
      expect(item.title).toBe('remote-active');
    }
  });

  it('rejects whitespace-only ids, strips padded unsafe ids, rejects rolled-over dates, and resolves intra-array duplicates', () => {
    expect(
      mergeConfigBlobValue(
        'prumo_ai_chat_history_v1',
        JSON.stringify([{ id: '   ', updatedAt: '2026-06-02T12:00:00.000Z' }]),
        JSON.stringify([{ id: 'ok', updatedAt: '2026-06-02T12:00:00.000Z' }]),
        true
      )
    ).toBeNull();

    const paddedUnsafe = mergeConfigBlobValue(
      'prumo_ai_chat_history_v1',
      JSON.stringify([
        { id: ' __proto__ ', updatedAt: '2026-06-02T12:00:00.000Z' },
        { id: 'c-dup', updatedAt: '2026-06-02T12:00:00.000Z', deletedAt: '2026-06-02T12:00:00.000Z' },
        { id: 'c-dup', updatedAt: '2026-06-02T12:00:00.000Z', title: 'stale-active' },
      ]),
      JSON.stringify([
        { id: 'c-rollover', updatedAt: '2026-02-29T12:00:00.000Z', title: 'invalid-non-leap' },
        { id: 'c-leap', updatedAt: '2024-02-29T12:00:00.000Z', title: 'valid-leap' },
      ]),
      false
    );
    const parsed = JSON.parse(paddedUnsafe!) as Array<{ id: string; deletedAt?: string; title?: string }>;
    expect(parsed.some((i) => i.id.trim() === '__proto__')).toBe(false);
    expect(parsed.find((i) => i.id === 'c-dup')?.deletedAt).toBe('2026-06-02T12:00:00.000Z');
    expect(parsed.find((i) => i.id === 'c-leap')?.title).toBe('valid-leap');
  });

  it('rejects invalid non-leap deletedAt so an active valid entry wins on preferRemoteOnConflict', () => {
    const localRaw = JSON.stringify([
      { id: 'c1', updatedAt: '2026-03-01T12:00:00.000Z', deletedAt: '2026-02-29T12:00:00.000Z' },
    ]);
    const remoteRaw = JSON.stringify([
      { id: 'c1', updatedAt: '2026-03-01T12:00:00.000Z', title: 'active' },
    ]);
    const merged = JSON.parse(
      mergeConfigBlobValue('prumo_ai_chat_history_v1', localRaw, remoteRaw, true)!
    ) as Array<{ id: string; title?: string; deletedAt?: string }>;
    expect(merged[0].title).toBe('active');
    expect(merged[0].deletedAt).toBeUndefined();
  });

  it('caps merged prumo_ai_chat_history_v1 at 30 active, 40 tombstones, and 512 KB UTF-8', () => {
    const makeActive = (id: string, minuteOffset: number, text = 'oi') => ({
      id,
      title: id,
      preview: text,
      createdAt: new Date(Date.UTC(2026, 5, 1, 0, minuteOffset)).toISOString(),
      updatedAt: new Date(Date.UTC(2026, 5, 1, 0, minuteOffset)).toISOString(),
      messageCount: 1,
      messages: [{ id: `${id}-m1`, role: 'user', text }],
    });
    const makeTombstone = (id: string, minuteOffset: number) => {
      const ts = new Date(Date.UTC(2026, 5, 1, 0, minuteOffset)).toISOString();
      return {
        id,
        title: '',
        preview: '',
        createdAt: ts,
        updatedAt: ts,
        deletedAt: ts,
        messageCount: 0,
        messages: [],
      };
    };

    const localItems = [
      ...Array.from({ length: 30 }, (_, i) => makeActive(`l-a-${i}`, i * 2)),
      ...Array.from({ length: 40 }, (_, i) => makeTombstone(`l-t-${i}`, i * 2)),
      makeActive('overlap-del', 50, 'stale active'),
    ];
    const remoteItems = [
      ...Array.from({ length: 30 }, (_, i) => makeActive(`r-a-${i}`, i * 2 + 1)),
      ...Array.from({ length: 40 }, (_, i) => makeTombstone(`r-t-${i}`, i * 2 + 1)),
      makeTombstone('overlap-del', 200),
    ];

    const mergedRaw = mergeConfigBlobValue(
      'prumo_ai_chat_history_v1',
      JSON.stringify(localItems),
      JSON.stringify(remoteItems),
      false
    );
    expect(mergedRaw).not.toBeNull();
    const merged = JSON.parse(mergedRaw!) as Array<{ id: string; deletedAt?: string }>;
    const active = merged.filter((item) => !item.deletedAt);
    const tombstones = merged.filter((item) => Boolean(item.deletedAt));

    expect(active).toHaveLength(AI_CHAT_HISTORY_MAX_THREADS);
    expect(tombstones).toHaveLength(AI_CHAT_HISTORY_MAX_TOMBSTONES);
    expect(active[0].id).toBe('r-a-29');
    expect(tombstones[0].id).toBe('overlap-del');
    expect(active.some((item) => item.id === 'overlap-del')).toBe(false);
    expect(new TextEncoder().encode(mergedRaw!).length).toBeLessThanOrEqual(
      AI_CHAT_HISTORY_MAX_SERIALIZED_BYTES
    );

    // Byte budget cap: 15 large local + 15 large remote (> 512 KB combined)
    const bigMsg = 'ação café 💸 '.repeat(250);
    const largeLocal = Array.from({ length: 15 }, (_, i) => ({
      id: `big-l-${i}`,
      title: `Big L ${i}`,
      preview: 'big',
      createdAt: new Date(Date.UTC(2026, 5, 1, 0, i)).toISOString(),
      updatedAt: new Date(Date.UTC(2026, 5, 1, 0, i)).toISOString(),
      messageCount: 10,
      messages: Array.from({ length: 10 }, (_, m) => ({
        id: `bl-${i}-${m}`,
        role: 'user',
        text: bigMsg,
      })),
    }));
    const largeRemote = Array.from({ length: 15 }, (_, i) => ({
      id: `big-r-${i}`,
      title: `Big R ${i}`,
      preview: 'big',
      createdAt: new Date(Date.UTC(2026, 5, 2, 0, i)).toISOString(),
      updatedAt: new Date(Date.UTC(2026, 5, 2, 0, i)).toISOString(),
      messageCount: 10,
      messages: Array.from({ length: 10 }, (_, m) => ({
        id: `br-${i}-${m}`,
        role: 'user',
        text: bigMsg,
      })),
    }));
    const mergedBig = mergeConfigBlobValue(
      'prumo_ai_chat_history_v1',
      JSON.stringify(largeLocal),
      JSON.stringify(largeRemote),
      true
    );
    expect(mergedBig).not.toBeNull();
    expect(
      new TextEncoder().encode(JSON.stringify(largeLocal) + JSON.stringify(largeRemote)).length
    ).toBeGreaterThan(AI_CHAT_HISTORY_MAX_SERIALIZED_BYTES);
    expect(new TextEncoder().encode(mergedBig!).length).toBeLessThanOrEqual(
      AI_CHAT_HISTORY_MAX_SERIALIZED_BYTES
    );
  });
});
