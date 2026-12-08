import { type ComponentType, type SVGProps, useMemo, useRef, useState } from "react";
import { cn } from "../lib/cn";
import { renderMarkdown } from "../lib/markdown";
import {
  BoldIcon,
  CodeBracesIcon,
  HeadingIcon,
  ItalicIcon,
  LinkIcon,
  ListIcon,
  ListOrderedIcon,
  QuoteIcon,
} from "./icons";
import { fieldSurface } from "./ui/field";

type Format =
  | { readonly kind: "wrap"; readonly before: string; readonly after: string; readonly placeholder: string }
  | { readonly kind: "line"; readonly prefix: string };

const tools: ReadonlyArray<{ label: string; icon: ComponentType<SVGProps<SVGSVGElement>>; format: Format }> = [
  { label: "Heading", icon: HeadingIcon, format: { kind: "line", prefix: "## " } },
  { label: "Bold", icon: BoldIcon, format: { kind: "wrap", before: "**", after: "**", placeholder: "bold text" } },
  { label: "Italic", icon: ItalicIcon, format: { kind: "wrap", before: "*", after: "*", placeholder: "italic text" } },
  { label: "Bulleted list", icon: ListIcon, format: { kind: "line", prefix: "- " } },
  { label: "Numbered list", icon: ListOrderedIcon, format: { kind: "line", prefix: "1. " } },
  { label: "Quote", icon: QuoteIcon, format: { kind: "line", prefix: "> " } },
  {
    label: "Link",
    icon: LinkIcon,
    format: { kind: "wrap", before: "[", after: "](https://)", placeholder: "link text" },
  },
  { label: "Code", icon: CodeBracesIcon, format: { kind: "wrap", before: "`", after: "`", placeholder: "code" } },
];

/** Applies a Markdown format to the selection and returns the new value and selection. */
const apply = (value: string, start: number, end: number, format: Format) => {
  if (format.kind === "wrap") {
    const selected = value.slice(start, end) || format.placeholder;
    const next = value.slice(0, start) + format.before + selected + format.after + value.slice(end);
    const from = start + format.before.length;
    return { next, from, to: from + selected.length };
  }
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  const block = value.slice(lineStart, end);
  const prefixed = block
    .split("\n")
    .map((line) => (line.startsWith(format.prefix) ? line.slice(format.prefix.length) : format.prefix + line))
    .join("\n");
  const next = value.slice(0, lineStart) + prefixed + value.slice(end);
  return { next, from: lineStart, to: lineStart + prefixed.length };
};

/** Markdown field: a toolbar of ghost 28px buttons, Write/Preview, and a raw Markdown editor. */
export function MarkdownField({
  id,
  label,
  value,
  error,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly error: string | undefined;
  readonly onChange: (value: string) => void;
}) {
  const [preview, setPreview] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const html = useMemo(() => (preview ? renderMarkdown(value) : ""), [preview, value]);

  const format = (spec: Format) => {
    const textarea = editor.current;
    if (!textarea) return;
    const { next, from, to } = apply(value, textarea.selectionStart, textarea.selectionEnd, spec);
    onChange(next);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(from, to);
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between">
        <label htmlFor={id} className="font-medium text-sm leading-[18px]">
          {label}
        </label>
        <span className="text-fg-subtle text-xs">Markdown</span>
      </div>
      <div
        className={cn(
          fieldSurface,
          "flex flex-col p-0 focus-within:border-line-focus focus-within:bg-panel focus-within:ring-3 focus-within:ring-ring",
          error && "border-danger-strong/60",
        )}
      >
        <div className="flex h-10 items-center gap-0.5 border-line border-b px-1.5">
          {tools.map(({ label: name, icon: Icon, format: spec }) => (
            <button
              key={name}
              type="button"
              aria-label={name}
              title={name}
              disabled={preview}
              onClick={() => format(spec)}
              className="grid size-7 cursor-pointer place-items-center rounded-item border-0 bg-transparent text-fg-muted hover:bg-fill hover:text-fg disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4"
            >
              <Icon />
            </button>
          ))}
          <div
            className="ml-auto flex h-7 gap-0.5 rounded-[10px] bg-fill p-0.5"
            role="tablist"
            aria-label={`${label} view`}
          >
            {(["Write", "Preview"] as const).map((tab) => {
              const active = (tab === "Preview") === preview;
              return (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setPreview(tab === "Preview")}
                  className={cn(
                    "cursor-pointer rounded-[8px] border-0 bg-transparent px-2 font-medium text-xs",
                    active
                      ? "bg-fill-selected text-fg shadow-[0_1px_2px_rgb(0_0_0/0.3)]"
                      : "text-fg-muted hover:text-fg",
                  )}
                >
                  {tab}
                </button>
              );
            })}
          </div>
        </div>
        {preview ? (
          value.trim() ? (
            // biome-ignore lint/security/noDangerouslySetInnerHtml: renderMarkdown escapes all input before adding markup
            <div className="prose min-h-48 px-3.5 py-3" dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            <p className="m-0 min-h-48 px-3.5 py-3 text-fg-subtle">Nothing to preview yet.</p>
          )
        ) : (
          <textarea
            ref={editor}
            id={id}
            value={value}
            placeholder="Write in Markdown"
            aria-invalid={error ? true : undefined}
            onChange={(event) => onChange(event.target.value)}
            className="block min-h-48 w-full resize-y border-0 bg-transparent px-3.5 py-3 text-[15px] text-fg leading-6 outline-none [field-sizing:content] placeholder:text-fg-subtle"
          />
        )}
      </div>
      {error ? (
        <p role="alert" className="m-0 text-danger text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}
