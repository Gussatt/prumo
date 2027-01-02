/**
 * Pure-JS SQLite-compatible persistence fallback for Web environments where
 * expo-sqlite's SharedArrayBuffer / OPFS worker is unavailable (e.g. HTTP or
 * hosts without COOP/COEP headers). Persists to window.localStorage.
 */

const STORAGE_KEY = 'sheeting_web_db_v1';

const TABLES = [
  'transactions',
  'budget_categories',
  'tags',
  'tag_keywords',
  'daily_status',
  'config',
  'credit_cards',
] as const;

type TableName = (typeof TABLES)[number];
export type SqlValue = string | number | boolean | null | undefined;
type Row = Record<string, SqlValue>;

function isTableName(name: string): name is TableName {
  return (TABLES as readonly string[]).includes(name);
}

function getStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore security errors in restricted contexts
  }
  return null;
}

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let inSingleQuote = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "'" && input[i - 1] !== '\\') {
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }
    if (!inSingleQuote) {
      if (ch === '(') depth += 1;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        parts.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function parseLiteral(expr: string, params: SqlValue[], paramCursor: { idx: number }): SqlValue {
  const trimmed = expr.trim();
  if (trimmed === '?') {
    const val = params[paramCursor.idx];
    paramCursor.idx += 1;
    return val;
  }
  if (/^NULL$/i.test(trimmed)) return null;
  if (/^TRUE$/i.test(trimmed)) return 1;
  if (/^FALSE$/i.test(trimmed)) return 0;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

type CoalesceArg = { kind: 'col'; col: string } | { kind: 'val'; val: SqlValue };
type UpdateAssignment =
  | { kind: 'static'; col: string; val: SqlValue }
  | { kind: 'coalesce'; col: string; args: CoalesceArg[] };

function parseUpdateAssignment(
  col: string,
  expr: string,
  params: SqlValue[],
  cursor: { idx: number },
): UpdateAssignment {
  const coalesceMatch = expr.match(/^COALESCE\((.+)\)$/i);
  if (coalesceMatch) {
    const rawArgs = splitTopLevelCommas(coalesceMatch[1]);
    const args: CoalesceArg[] = rawArgs.map((argRaw) => {
      const trimmed = argRaw.trim();
      if (
        trimmed !== '?' &&
        !/^(NULL|TRUE|FALSE)$/i.test(trimmed) &&
        !/^-?\d+(\.\d+)?$/.test(trimmed) &&
        !(trimmed.startsWith("'") && trimmed.endsWith("'")) &&
        /^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(trimmed)
      ) {
        return { kind: 'col', col: trimmed.split('.').pop()! };
      }
      return { kind: 'val', val: parseLiteral(trimmed, params, cursor) };
    });
    return { kind: 'coalesce', col, args };
  }
  return { kind: 'static', col, val: parseLiteral(expr, params, cursor) };
}

function matchesWhere(row: Row, whereClause: string | undefined, params: SqlValue[], paramCursor: { idx: number }): boolean {
  if (!whereClause || !whereClause.trim()) return true;
  const conditions = whereClause.split(/\s+AND\s+/i);

  for (const condRaw of conditions) {
    const cond = condRaw.trim();
    if (!cond) continue;

    let m = cond.match(/^([a-zA-Z0-9_.]+)\s+IS\s+NULL$/i);
    if (m) {
      const col = m[1].split('.').pop()!;
      if (row[col] !== null && row[col] !== undefined) return false;
      continue;
    }

    m = cond.match(/^([a-zA-Z0-9_.]+)\s+IS\s+NOT\s+NULL$/i);
    if (m) {
      const col = m[1].split('.').pop()!;
      if (row[col] === null || row[col] === undefined) return false;
      continue;
    }

    m = cond.match(/^([a-zA-Z0-9_.]+)\s*(=|!=|<>|>|>=|<|<=)\s*(.+)$/);
    if (m) {
      const col = m[1].split('.').pop()!;
      const op = m[2];
      const rhs = parseLiteral(m[3], params, paramCursor);
      const lhs = row[col];

      if (op === '=') {
        if (lhs !== rhs) return false;
      } else if (op === '!=' || op === '<>') {
        if (lhs === rhs) return false;
      } else if (lhs == null || rhs == null) {
        return false;
      } else if (op === '>') {
        if (!(lhs > rhs)) return false;
      } else if (op === '>=') {
        if (!(lhs >= rhs)) return false;
      } else if (op === '<') {
        if (!(lhs < rhs)) return false;
      } else if (op === '<=') {
        if (!(lhs <= rhs)) return false;
      }
      continue;
    }
  }

  return true;
}

export class WebStorageSQLFallback {
  private tables: Record<TableName, Row[]>;
  private batchDepth = 0;

  constructor() {
    this.tables = {
      transactions: [],
      budget_categories: [],
      tags: [],
      tag_keywords: [],
      daily_status: [],
      config: [],
      credit_cards: [],
    };
    this.loadFromStorage();
  }

  private loadFromStorage() {
    const storage = getStorage();
    if (!storage) return;
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const tbl of TABLES) {
          if (Array.isArray(parsed[tbl])) {
            this.tables[tbl] = parsed[tbl];
          }
        }
      }
    } catch {
      // Corrupt storage: start clean
    }
  }

  private saveToStorage() {
    if (this.batchDepth > 0) return;
    const storage = getStorage();
    if (!storage) return;
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(this.tables));
    } catch {
      // Ignore quota errors
    }
  }

  async withTransaction(task: () => Promise<void>): Promise<void> {
    this.batchDepth += 1;
    try {
      await task();
    } finally {
      this.batchDepth -= 1;
      if (this.batchDepth === 0) {
        this.saveToStorage();
      }
    }
  }

  query(sql: string, params: SqlValue[] = []): Row[] {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    // Special JOIN query for auto-tagging in useTransaction.ts
    if (/FROM\s+tag_keywords\s+JOIN\s+tags/i.test(normalized)) {
      const activeTags = new Map(
        this.tables.tags
          .filter((t) => t.deleted_at == null)
          .map((t) => [t.id, t]),
      );
      return this.tables.tag_keywords
        .filter((kw) => kw.deleted_at == null && activeTags.has(kw.tag_id))
        .map((kw) => ({
          tag_id: kw.tag_id,
          keyword: kw.keyword,
          _tagName: String(activeTags.get(kw.tag_id)?.name || ''),
        }))
        .sort((a, b) => a._tagName.localeCompare(b._tagName))
        .map(({ tag_id, keyword }) => ({ tag_id, keyword }));
    }

    const selectMatch = normalized.match(
      /^SELECT\s+(.+?)\s+FROM\s+([a-zA-Z0-9_]+)(?:\s+WHERE\s+(.+?))?(?:\s+ORDER\s+BY\s+(.+?))?(?:\s+LIMIT\s+(\d+))?$/i,
    );
    if (!selectMatch) return [];

    const [, colsExpr, tableName, whereClause, orderByClause, limitRaw] = selectMatch;
    if (!isTableName(tableName)) return [];

    const rows = this.tables[tableName].filter((row) =>
      matchesWhere(row, whereClause, params, { idx: 0 }),
    );

    if (/COUNT\(\*\)\s+AS\s+cnt/i.test(colsExpr)) {
      return [{ cnt: rows.length }];
    }

    let sorted = [...rows];
    if (orderByClause) {
      const orderParts = orderByClause.split(',').map((p) => p.trim());
      sorted.sort((a, b) => {
        for (const part of orderParts) {
          const [colRaw, dirRaw] = part.split(/\s+/);
          const col = colRaw.split('.').pop()!;
          const desc = /^DESC$/i.test(dirRaw || '');
          const va = a[col] ?? '';
          const vb = b[col] ?? '';
          if (va < vb) return desc ? 1 : -1;
          if (va > vb) return desc ? -1 : 1;
        }
        return 0;
      });
    }

    if (limitRaw !== undefined) {
      const limit = Number(limitRaw);
      if (Number.isFinite(limit) && limit >= 0) {
        sorted = sorted.slice(0, limit);
      }
    }

    if (colsExpr.trim() === '*') {
      return sorted.map((r) => ({ ...r }));
    }

    const selectedCols = splitTopLevelCommas(colsExpr).map((c) => {
      const asMatch = c.match(/^([a-zA-Z0-9_.]+)\s+AS\s+([a-zA-Z0-9_]+)$/i);
      if (asMatch) {
        return { src: asMatch[1].split('.').pop()!, dest: asMatch[2] };
      }
      const col = c.split('.').pop()!;
      return { src: col, dest: col };
    });

    return sorted.map((r) => {
      const out: Row = {};
      for (const { src, dest } of selectedCols) {
        out[dest] = r[src];
      }
      return out;
    });
  }

  exec(sql: string, params: SqlValue[] = []): void {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    // DELETE
    const deleteMatch = normalized.match(/^DELETE\s+FROM\s+([a-zA-Z0-9_]+)(?:\s+WHERE\s+(.+))?$/i);
    if (deleteMatch) {
      const [, tableName, whereClause] = deleteMatch;
      if (!isTableName(tableName)) return;
      if (!whereClause) {
        this.tables[tableName] = [];
      } else {
        this.tables[tableName] = this.tables[tableName].filter(
          (row) => !matchesWhere(row, whereClause, params, { idx: 0 }),
        );
      }
      this.saveToStorage();
      return;
    }

    // UPDATE
    const updateMatch = normalized.match(
      /^UPDATE\s+([a-zA-Z0-9_]+)\s+SET\s+(.+?)(?:\s+WHERE\s+(.+))?$/i,
    );
    if (updateMatch) {
      const [, tableName, setClause, whereClause] = updateMatch;
      if (!isTableName(tableName)) return;
      const assignments = splitTopLevelCommas(setClause).map((part) => {
        const eqIdx = part.indexOf('=');
        return {
          col: part.slice(0, eqIdx).trim(),
          expr: part.slice(eqIdx + 1).trim(),
        };
      });

      const cursor = { idx: 0 };
      const evaluatedAssignments = assignments.map(({ col, expr }) =>
        parseUpdateAssignment(col, expr, params, cursor),
      );
      const whereStartIdx = cursor.idx;

      for (const row of this.tables[tableName]) {
        if (matchesWhere(row, whereClause, params, { idx: whereStartIdx })) {
          for (const assignment of evaluatedAssignments) {
            if (assignment.kind === 'static') {
              row[assignment.col] = assignment.val;
            } else {
              let resolved: SqlValue = null;
              for (const arg of assignment.args) {
                const candidate = arg.kind === 'col' ? row[arg.col] : arg.val;
                if (candidate !== null && candidate !== undefined) {
                  resolved = candidate;
                  break;
                }
              }
              row[assignment.col] = resolved;
            }
          }
        }
      }
      this.saveToStorage();
      return;
    }

    // INSERT ... [ON CONFLICT(...) DO UPDATE SET ...]
    const insertMatch = normalized.match(
      /^INSERT\s+INTO\s+([a-zA-Z0-9_]+)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)(?:\s+ON\s+CONFLICT\s*\(([^)]+)\)\s+DO\s+UPDATE\s+SET\s+(.+))?$/i,
    );
    if (insertMatch) {
      const [, tableName, colsRaw, valsRaw, conflictColRaw, conflictSetRaw] = insertMatch;
      if (!isTableName(tableName)) return;

      const cols = splitTopLevelCommas(colsRaw);
      const valExprs = splitTopLevelCommas(valsRaw);
      const cursor = { idx: 0 };
      const newRow: Row = {};
      for (let i = 0; i < cols.length; i++) {
        newRow[cols[i]] = parseLiteral(valExprs[i] ?? 'NULL', params, cursor);
      }
      if (!('updated_at' in newRow)) {
        newRow.updated_at = new Date().toISOString();
      }
      if (!('deleted_at' in newRow)) {
        newRow.deleted_at = null;
      }

      const conflictCol = conflictColRaw?.trim();
      if (conflictCol) {
        const existingIdx = this.tables[tableName].findIndex(
          (r) => r[conflictCol] === newRow[conflictCol],
        );
        if (existingIdx >= 0 && conflictSetRaw) {
          const existing = this.tables[tableName][existingIdx];
          const setParts = splitTopLevelCommas(conflictSetRaw);
          for (const part of setParts) {
            const eqIdx = part.indexOf('=');
            const col = part.slice(0, eqIdx).trim();
            const expr = part.slice(eqIdx + 1).trim();

            const coalesceMatch = expr.match(
              /^COALESCE\(\s*excluded\.([a-zA-Z0-9_]+)\s*,\s*[a-zA-Z0-9_]+\.([a-zA-Z0-9_]+)\s*\)$/i,
            );
            const caseToggleMatch = expr.match(
              /^CASE\s+WHEN\s+(?:[a-zA-Z0-9_]+\.)?([a-zA-Z0-9_]+)\s*=\s*1\s+THEN\s+0\s+ELSE\s+1\s+END$/i,
            );
            if (coalesceMatch) {
              const exCol = coalesceMatch[1];
              const tblCol = coalesceMatch[2];
              existing[col] = newRow[exCol] ?? existing[tblCol] ?? null;
            } else if (caseToggleMatch) {
              const tblCol = caseToggleMatch[1];
              existing[col] = existing[tblCol] === 1 || existing[tblCol] === true ? 0 : 1;
            } else if (/^excluded\.([a-zA-Z0-9_]+)$/i.test(expr)) {
              const exCol = expr.split('.')[1];
              existing[col] = newRow[exCol];
            } else {
              existing[col] = parseLiteral(expr, params, cursor);
            }
          }
          this.saveToStorage();
          return;
        }
      }

      this.tables[tableName].push(newRow);
      this.saveToStorage();
    }
  }
}
