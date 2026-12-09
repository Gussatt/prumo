interface CacheEntry {
  data: unknown[];
  tables: ReadonlySet<string>;
}

interface InFlightEntry {
  promise: Promise<unknown[]>;
  tables: ReadonlySet<string>;
  generation: number;
  invalidated: boolean;
}

export function makeQueryCacheKey(query: string, params?: readonly unknown[]): string {
  return JSON.stringify([query, params ?? []]);
}

function setsOverlap(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const item of a) {
    if (b.has(item)) return true;
  }
  return false;
}

export class SQLQueryCache {
  private entries = new Map<string, CacheEntry>();
  private inFlight = new Map<string, InFlightEntry>();
  private generation = 0;

  get<T>(key: string): T[] | undefined {
    const entry = this.entries.get(key);
    return entry ? (entry.data as T[]) : undefined;
  }

  set<T>(key: string, data: T[], tables: ReadonlySet<string>): void {
    this.entries.set(key, {
      data,
      tables: new Set(tables),
    });
  }

  getOrFetch<T>(
    key: string,
    tables: ReadonlySet<string>,
    fetcher: () => Promise<T[]>
  ): Promise<T[]> {
    const cached = this.entries.get(key);
    if (cached) {
      return Promise.resolve(cached.data as T[]);
    }

    const existing = this.inFlight.get(key);
    if (existing) {
      return existing.promise as Promise<T[]>;
    }

    const startGeneration = this.generation;
    const tableCopy = new Set(tables);

    const flight: InFlightEntry = {
      promise: Promise.resolve([]),
      tables: tableCopy,
      generation: startGeneration,
      invalidated: false,
    };

    const promise = fetcher().then(
      (data) => {
        if (this.inFlight.get(key) === flight) {
          this.inFlight.delete(key);
        }
        if (!flight.invalidated && flight.generation === this.generation) {
          this.entries.set(key, {
            data,
            tables: tableCopy,
          });
        }
        return data;
      },
      (err) => {
        if (this.inFlight.get(key) === flight) {
          this.inFlight.delete(key);
        }
        throw err;
      }
    );

    flight.promise = promise;
    this.inFlight.set(key, flight);
    return promise;
  }

  invalidate(changedTables?: ReadonlySet<string>): void {
    if (!changedTables || changedTables.size === 0) {
      this.generation += 1;
      this.entries.clear();
      for (const flight of this.inFlight.values()) {
        flight.invalidated = true;
      }
      this.inFlight.clear();
      return;
    }

    for (const [key, entry] of this.entries.entries()) {
      if (entry.tables.size === 0 || setsOverlap(entry.tables, changedTables)) {
        this.entries.delete(key);
      }
    }

    for (const [key, flight] of this.inFlight.entries()) {
      if (flight.tables.size === 0 || setsOverlap(flight.tables, changedTables)) {
        flight.invalidated = true;
        this.inFlight.delete(key);
      }
    }
  }

  clear(): void {
    this.invalidate(undefined);
  }
}

export const sqlQueryCache = new SQLQueryCache();
