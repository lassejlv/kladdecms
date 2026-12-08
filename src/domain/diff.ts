/** One run of a diff: tokens both sides share, or tokens only the old or the new side has. */
export interface DiffPart {
  readonly type: "equal" | "delete" | "insert";
  readonly value: string;
}

/**
 * Myers' O(ND) diff over two token lists, as runs of equal, deleted and inserted tokens joined back
 * into strings. Inputs past `limit` edits fall back to one delete and one insert, which keeps a
 * rewrite of a long document cheap.
 */
export const diffTokens = (a: ReadonlyArray<string>, b: ReadonlyArray<string>, limit = 2000): DiffPart[] => {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const parts: DiffPart[] = [];
  const push = (type: DiffPart["type"], value: string) => {
    if (!value) return;
    const last = parts.at(-1);
    if (last?.type === type) parts[parts.length - 1] = { type, value: last.value + value };
    else parts.push({ type, value });
  };
  push("equal", a.slice(0, start).join(""));
  for (const part of middle(a.slice(start, endA), b.slice(start, endB), limit)) push(part.type, part.value);
  push("equal", a.slice(endA).join(""));
  return parts;
};

const middle = (a: ReadonlyArray<string>, b: ReadonlyArray<string>, limit: number): DiffPart[] => {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, limit);
  const offset = max + 1;
  const v = new Int32Array(2 * offset + 1);
  const at = (row: Int32Array, k: number) => row[offset + k] ?? 0;
  /** Whether the path to diagonal k comes down from k + 1 (an insert) rather than across from k - 1. */
  const down = (row: Int32Array, k: number, d: number) => k === -d || (k !== d && at(row, k - 1) < at(row, k + 1));
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = down(v, k, d) ? at(v, k + 1) : at(v, k - 1) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) {
    return [
      { type: "delete", value: a.join("") },
      { type: "insert", value: b.join("") },
    ];
  }
  const reversed: DiffPart[] = [];
  let x = n;
  let y = m;
  const equalBack = (toX: number, toY: number) => {
    while (x > toX && y > toY) {
      x--;
      y--;
      reversed.push({ type: "equal", value: a[x] ?? "" });
    }
  };
  for (let d = found; d > 0; d--) {
    const previous = trace[d] ?? v;
    const k = x - y;
    const fromInsert = down(previous, k, d);
    const prevK = fromInsert ? k + 1 : k - 1;
    const prevX = at(previous, prevK);
    equalBack(prevX, prevX - prevK);
    if (fromInsert) {
      y--;
      reversed.push({ type: "insert", value: b[y] ?? "" });
    } else {
      x--;
      reversed.push({ type: "delete", value: a[x] ?? "" });
    }
  }
  equalBack(0, 0);
  return reversed.reverse();
};

/** Lines with their line breaks, so joining the parts gives the text back. */
export const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** Words, runs of whitespace and single punctuation marks. */
export const words = (text: string) => text.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];

export const diffLines = (a: string, b: string) => diffTokens(lines(a), lines(b));
export const diffWords = (a: string, b: string) => diffTokens(words(a), words(b));

/** Structural equality for JSON values (entry data, field definitions). */
export const sameJson = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => sameJson(item, b[i]));
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left).filter((key) => left[key] !== undefined);
  return (
    keys.length === Object.keys(right).filter((key) => right[key] !== undefined).length &&
    keys.every((key) => sameJson(left[key], right[key]))
  );
};
