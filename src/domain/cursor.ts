import { Effect } from "effect";
import { ValidationFailed } from "../api/errors";

/** Keyset pagination position: the sort timestamp and id of the last item on the previous page. */
export interface Cursor {
  readonly at: number;
  readonly id: string;
}

export const encodeCursor = (cursor: Cursor) =>
  btoa(`${cursor.at}:${cursor.id}`).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

export const decodeCursor = (value: string) =>
  Effect.try({
    try: () => {
      const [at, id] = atob(value.replaceAll("-", "+").replaceAll("_", "/")).split(":");
      if (!at || !id || !/^\d+$/.test(at)) throw new Error("Malformed cursor");
      return { at: Number(at), id } satisfies Cursor;
    },
    catch: () =>
      new ValidationFailed({
        message: "Invalid query",
        issues: [{ path: "query.cursor", message: "Expected a cursor returned by a previous page" }],
      }),
  });

/** Splits a page fetched with limit + 1 rows into the page and the cursor for the next one. */
export const toPage = <T>(rows: ReadonlyArray<T>, limit: number, cursorOf: (row: T) => Cursor) => {
  const data = rows.slice(0, limit);
  const last = data.at(-1);
  return {
    data,
    nextCursor: rows.length > limit && last ? encodeCursor(cursorOf(last)) : null,
  };
};
