/** Joins class names, skipping falsy values. */
export const cn = (...classes: ReadonlyArray<string | false | null | undefined>) => classes.filter(Boolean).join(" ");
