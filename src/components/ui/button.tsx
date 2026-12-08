import type { ComponentProps } from "react";
import { cn } from "../../lib/cn";

const variants = {
  primary: "bg-accent text-accent-fg shadow-control hover:bg-accent-hover",
  neutral: "bg-fill-strong text-fg hover:bg-fill-strong-hover",
  inverse: "bg-fg text-ground shadow-control hover:bg-fg/90",
  ghost: "text-fg hover:bg-fill",
  "ghost-muted": "text-fg-muted hover:bg-fill hover:text-fg",
  danger: "bg-danger-solid text-fg shadow-control hover:bg-danger-solid-hover",
  "danger-ghost": "text-danger hover:bg-danger/12",
} as const;

const sizes = {
  xs: "h-6 gap-1 px-2 text-xs [&_svg]:size-3.5",
  sm: "h-7 gap-1.5 px-2.5 text-compact",
  md: "h-8 gap-1.5 px-2.5 text-sm max-md:h-10",
  lg: "h-9 gap-1.5 px-3 text-sm",
} as const;

const iconSizes = { xs: "w-6 px-0", sm: "w-7 px-0", md: "w-8 px-0 max-md:w-10", lg: "w-9 px-0" } as const;

export type ButtonVariant = keyof typeof variants;
export type ButtonSize = keyof typeof sizes;

export interface ButtonStyle {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly icon?: boolean;
  readonly align?: "center" | "between";
}

/** Class names for a button, for links and Base UI triggers that render as buttons. */
export const buttonClass = (
  { variant = "neutral", size = "md", icon = false, align = "center" }: ButtonStyle = {},
  extra?: string,
) =>
  cn(
    align === "center" ? "justify-center" : "justify-between",
    "inline-flex shrink-0 cursor-pointer select-none items-center whitespace-nowrap rounded-control border border-transparent font-medium",
    "transition-[background-color,color,box-shadow] duration-150 ease-standard [&_svg]:size-4 [&_svg]:shrink-0",
    "coarse:relative coarse:before:absolute coarse:before:top-1/2 coarse:before:left-1/2 coarse:before:h-11 coarse:before:w-full coarse:before:min-w-11 coarse:before:-translate-x-1/2 coarse:before:-translate-y-1/2 coarse:before:content-['']",
    "focus-visible:ring-3 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50",
    variants[variant],
    sizes[size],
    icon && iconSizes[size],
    extra,
  );

export interface ButtonProps extends ComponentProps<"button">, ButtonStyle {
  /** Swaps the label for three bouncing dots while an action runs; the width holds. */
  readonly loading?: boolean;
}

export function Button({ variant, size, icon, loading, className, children, disabled, type, ...props }: ButtonProps) {
  return (
    <button
      type={type ?? "button"}
      className={buttonClass({ variant, size, icon }, cn("relative", className))}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      <span className={cn("inline-flex items-center gap-[inherit]", loading && "invisible")}>{children}</span>
      {loading ? (
        <span className="absolute inset-0 flex items-center justify-center gap-[3px]" aria-hidden>
          {[0, 1, 2].map((dot) => (
            <i
              key={dot}
              className="size-1 rounded-full bg-current opacity-45 motion-safe:animate-[dot_1s_ease-in-out_infinite]"
              style={{ animationDelay: `${dot * 150}ms` }}
            />
          ))}
        </span>
      ) : null}
    </button>
  );
}
