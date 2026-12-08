import { Select as Base } from "@base-ui/react/select";
import { useI18n } from "../../i18n/context";
import { cn } from "../../lib/cn";
import { CheckIcon, ChevronUpDownIcon } from "../icons";
import { buttonClass } from "./button";
import { itemClass, popupSurface } from "./overlay";

export interface Option<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean;
}

/** The kit's select: a neutral trigger over a Base UI popup. Never a native select. */
export function Select<T extends string>({
  value,
  onChange,
  options,
  placeholder,
  id,
  className,
  invalid,
  size = "md",
  "aria-label": ariaLabel,
}: {
  readonly value: T | null;
  readonly onChange: (value: T) => void;
  readonly options: ReadonlyArray<Option<T>>;
  readonly placeholder?: string;
  readonly id?: string;
  readonly className?: string;
  readonly invalid?: boolean;
  readonly size?: "sm" | "md";
  readonly "aria-label"?: string;
}) {
  const { t } = useI18n();
  return (
    <Base.Root
      items={options.map((option) => ({ value: option.value, label: option.label }))}
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next as T);
      }}
    >
      <Base.Trigger
        id={id}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        className={buttonClass(
          { variant: "neutral", size, align: "between" },
          cn(
            "font-normal",
            invalid && "ring-3 ring-danger-strong/25 border-danger-strong/60",
            "data-[popup-open]:bg-fill-strong-hover",
            className,
          ),
        )}
      >
        <Base.Value
          className="min-w-0 truncate data-[placeholder]:text-fg-subtle"
          placeholder={placeholder ?? t("common.select")}
        />
        <Base.Icon className="flex text-fg-icon">
          <ChevronUpDownIcon />
        </Base.Icon>
      </Base.Trigger>
      <Base.Portal>
        <Base.Positioner sideOffset={4} alignItemWithTrigger={false} className="z-50 outline-none">
          <Base.Popup
            className={cn(
              popupSurface,
              "max-h-[min(24rem,var(--available-height))] min-w-[var(--anchor-width)] overflow-y-auto",
            )}
          >
            <Base.List>
              {options.map((option) => (
                <Base.Item
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                  className={cn(itemClass, "pr-9 data-[selected]:text-fg")}
                >
                  <Base.ItemText className="min-w-0 truncate">{option.label}</Base.ItemText>
                  <Base.ItemIndicator className="absolute right-2.5 flex">
                    <CheckIcon />
                  </Base.ItemIndicator>
                </Base.Item>
              ))}
            </Base.List>
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}
