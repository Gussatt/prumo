import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SQLQueryCache, makeQueryCacheKey } from './queryCache';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('SQLQueryCache', () => {
  let cache: SQLQueryCache;

  beforeEach(() => {
    cache = new SQLQueryCache();
  });

  it('caches results by query+params key and returns synchronous hit', async () => {
    const keyA = makeQueryCacheKey('SELECT * FROM transactions WHERE type = ?', ['expense']);
    const keyB = makeQueryCacheKey('SELECT * FROM transactions WHERE type = ?', ['income']);
    const keyNoParams = makeQueryCacheKey('SELECT * FROM tags WHERE deleted_at IS NULL');
    const keyEmptyParams = makeQueryCacheKey('SELECT * FROM tags WHERE deleted_at IS NULL', []);

    expect(keyA).not.toBe(keyB);
    expect(keyNoParams).toBe(keyEmptyParams);
    expect(cache.get(keyA)).toBeUndefined();

    const rowsA = [{ id: '1', amount: 42 }];
    const fetcher = vi.fn(async () => rowsA);

    const first = await cache.getOrFetch(keyA, new Set(['transactions']), fetcher);
    expect(first).toEqual(rowsA);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Synchronous cache hit
    expect(cache.get(keyA)).toEqual(rowsA);
    expect(cache.get(keyB)).toBeUndefined();

    // Subsequent getOrFetch returns cached data without invoking fetcher again
    const second = await cache.getOrFetch(keyA, new Set(['transactions']), fetcher);
    expect(second).toEqual(rowsA);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('deduplicates concurrent in-flight fetches for identical keys', async () => {
    const key = makeQueryCacheKey('SELECT * FROM transactions WHERE deleted_at IS NULL');
    const deferred = createDeferred<{ id: string }[]>();
    const fetcher = vi.fn(() => deferred.promise);

    const p1 = cache.getOrFetch(key, new Set(['transactions']), fetcher);
    const p2 = cache.getOrFetch(key, new Set(['transactions']), fetcher);

    expect(fetcher).toHaveBeenCalledTimes(1);

    const rows = [{ id: 'tx-1' }, { id: 'tx-2' }];
    deferred.resolve(rows);

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(rows);
    expect(r2).toEqual(rows);
    expect(cache.get(key)).toEqual(rows);
  });

  it('invalidates only entries overlapping changedTables', () => {
    const txKey = makeQueryCacheKey('SELECT * FROM transactions WHERE deleted_at IS NULL');
    const tagsKey = makeQueryCacheKey('SELECT * FROM tags WHERE deleted_at IS NULL');
    const joinKey = makeQueryCacheKey(
      'SELECT * FROM tag_keywords JOIN tags ON tag_keywords.tag_id = tags.id'
    );

    cache.set(txKey, [{ id: 'tx-1' }], new Set(['transactions']));
    cache.set(tagsKey, [{ id: 'tag-1' }], new Set(['tags']));
    cache.set(joinKey, [{ id: 'kw-1' }], new Set(['tag_keywords', 'tags']));

    cache.invalidate(new Set(['tags']));

    expect(cache.get(txKey)).toEqual([{ id: 'tx-1' }]);
    expect(cache.get(tagsKey)).toBeUndefined();
    expect(cache.get(joinKey)).toBeUndefined();
  });

  it('invalidates all entries and drops stale in-flight promises when invalidate(undefined) fires during an in-flight read', async () => {
    const txKey = makeQueryCacheKey('SELECT * FROM transactions WHERE deleted_at IS NULL');
    const tagsKey = makeQueryCacheKey('SELECT * FROM tags WHERE deleted_at IS NULL');

    cache.set(tagsKey, [{ id: 'old-tag' }], new Set(['tags']));

    const staleDeferred = createDeferred<{ id: string }[]>();
    const staleFetcher = vi.fn(() => staleDeferred.promise);
    const stalePromise = cache.getOrFetch(txKey, new Set(['transactions']), staleFetcher);

    // Full reset (e.g. clearAllLocalData(), Cloud Sync, or Backup Restore) while read is in flight
    cache.invalidate(undefined);

    // Cached entries are immediately cleared
    expect(cache.get(tagsKey)).toBeUndefined();
    expect(cache.get(txKey)).toBeUndefined();

    // A new read started after reset must NOT share the pre-reset in-flight promise
    const freshDeferred = createDeferred<{ id: string }[]>();
    const freshFetcher = vi.fn(() => freshDeferred.promise);
    const freshPromise = cache.getOrFetch(txKey, new Set(['transactions']), freshFetcher);
    expect(freshFetcher).toHaveBeenCalledTimes(1);

    // Pre-reset promise resolves AFTER the reset with stale rows
    staleDeferred.resolve([{ id: 'stale-tx' }]);
    await stalePromise;

    // Cache must NOT have been repopulated with stale rows
    expect(cache.get(txKey)).toBeUndefined();

    // Post-reset fetch resolves and populates the cache cleanly
    freshDeferred.resolve([{ id: 'fresh-tx' }]);
    const freshResult = await freshPromise;
    expect(freshResult).toEqual([{ id: 'fresh-tx' }]);
    expect(cache.get(txKey)).toEqual([{ id: 'fresh-tx' }]);
  });

  it('drops stale in-flight promise on scoped invalidation without affecting unrelated in-flight reads', async () => {
    const txKey = makeQueryCacheKey('SELECT * FROM transactions WHERE deleted_at IS NULL');
    const cardsKey = makeQueryCacheKey('SELECT * FROM credit_cards WHERE deleted_at IS NULL');

    const txDeferred = createDeferred<{ id: string }[]>();
    const cardsDeferred = createDeferred<{ id: string }[]>();

    const txPromise = cache.getOrFetch(txKey, new Set(['transactions']), () => txDeferred.promise);
    const cardsPromise = cache.getOrFetch(cardsKey, new Set(['credit_cards']), () => cardsDeferred.promise);

    // Only transactions changed while both queries are in flight
    cache.invalidate(new Set(['transactions']));

    txDeferred.resolve([{ id: 'stale-tx' }]);
    cardsDeferred.resolve([{ id: 'card-1' }]);

    await Promise.all([txPromise, cardsPromise]);

    expect(cache.get(txKey)).toBeUndefined();
    expect(cache.get(cardsKey)).toEqual([{ id: 'card-1' }]);
  });
});
