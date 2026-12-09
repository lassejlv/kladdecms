import { Link, type LinkProps } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

/** Notra's icon tabs: a 32px track with 28px tabs; the active tab is a lifted ink step. */
export function Segmented({ children, label }: { readonly children: ReactNode; readonly label: string }) {
  return (
    <nav
      aria-label={label}
      className="inline-flex h-8 gap-0.5 rounded-control bg-fill p-0.5 shadow-[inset_0_0_0_1px_var(--line)]"
    >
      {children}
    </nav>
  );
}

const tabClass = (active: boolean) =>
  cn(
    "inline-flex h-7 items-center gap-1.5 rounded-[calc(var(--r-control)-2px)] px-2.5 font-medium text-fg-muted no-underline [corner-shape:squircle] hover:text-fg",
    active && "bg-fill-selected text-fg shadow-[0_1px_2px_rgb(0_0_0/0.3),inset_0_0_0_1px_var(--line)]",
  );

/** A segmented choice that isn't navigation (a radio group of tabs). */
export function SegmentedChoice<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly options: ReadonlyArray<{ readonly value: T; readonly label: ReactNode }>;
  readonly label: string;
}) {
  return (
    <fieldset
      aria-label={label}
      className="m-0 inline-flex h-8 min-w-0 gap-0.5 rounded-control border-0 bg-fill p-0.5 shadow-[inset_0_0_0_1px_var(--line)]"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={cn("cursor-pointer border-0 bg-transparent", tabClass(option.value === value))}
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}

export function SegmentedLink({
  active,
  children,
  ...props
}: LinkProps & { readonly active: boolean; readonly children: ReactNode }) {
  return (
    <Link {...props} aria-current={active ? "page" : undefined} className={tabClass(active)}>
      {children}
    </Link>
  );
}
