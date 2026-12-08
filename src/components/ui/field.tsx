import type { ComponentProps, ReactNode } from "react";
import { cn } from "../../lib/cn";

export const fieldSurface = cn(
  "w-full min-w-0 rounded-control border border-line-strong bg-[color-mix(in_oklab,var(--panel),black_8%)] text-sm text-fg shadow-field outline-none coarse:text-base",
  "transition-[background-color,border-color,box-shadow] duration-150 ease-out placeholder:text-fg-subtle",
  "hover:border-line-hover focus-visible:border-line-focus focus-visible:bg-panel focus-visible:ring-3 focus-visible:ring-ring",
  "aria-invalid:border-danger-strong/60 aria-invalid:ring-3 aria-invalid:ring-danger-strong/25",
  "disabled:cursor-not-allowed disabled:opacity-50",
);

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input className={cn(fieldSurface, "h-8 px-2.5 max-md:h-10", className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return (
    <textarea
      className={cn(fieldSurface, "block min-h-24 resize-y px-2.5 py-2 leading-5 [field-sizing:content]", className)}
      {...props}
    />
  );
}

/** An input with a fixed prefix (a URL base, a unit) inside the same field surface. */
export function InputGroup({
  prefix,
  className,
  invalid,
  ...props
}: ComponentProps<"input"> & { readonly prefix: ReactNode; readonly invalid?: boolean }) {
  return (
    <div
      className={cn(
        fieldSurface,
        "flex h-8 max-md:h-10 items-center has-[input:focus-visible]:border-line-focus has-[input:focus-visible]:bg-panel has-[input:focus-visible]:ring-3 has-[input:focus-visible]:ring-ring",
        invalid && "border-danger-strong/60 ring-3 ring-danger-strong/25",
        className,
      )}
    >
      <span className="shrink-0 whitespace-nowrap pl-2.5 text-fg-subtle">{prefix}</span>
      <input
        className="h-full min-w-0 flex-1 bg-transparent pr-2.5 outline-none"
        aria-invalid={invalid || undefined}
        {...props}
      />
    </div>
  );
}

export interface FieldProps {
  readonly label: ReactNode;
  readonly htmlFor?: string;
  readonly help?: ReactNode;
  readonly error?: string | undefined;
  readonly counter?: string | undefined;
  readonly children: ReactNode;
  readonly className?: string;
}

/** Label, control, then help or the error from the API, 8px apart. */
export function Field({ label, htmlFor, help, error, counter, children, className }: FieldProps) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={htmlFor} className="font-medium text-fg text-sm leading-[18px] [overflow-wrap:anywhere]">
          {label}
        </label>
        {counter ? <span className="shrink-0 text-fg-subtle text-xs tabular-nums">{counter}</span> : null}
      </div>
      {children}
      {error ? (
        <p role="alert" className="text-danger text-xs">
          {error}
        </p>
      ) : help ? (
        <p className="text-fg-muted text-xs">{help}</p>
      ) : null}
    </div>
  );
}
