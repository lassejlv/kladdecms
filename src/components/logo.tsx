import { markPath, markViewBox } from "../lib/brand";

/**
 * The kladde mark. Its k is drawn on a 16px grid, so it stays crisp only at whole-grid sizes: 16, 20, 24
 * or 32. The tile takes the text colour and the k is a cut-out, so it shows whatever sits behind it.
 */
export function KladdeMark({
  size = 24,
  className,
}: {
  readonly size?: 16 | 20 | 24 | 32;
  readonly className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={markViewBox}
      fill="currentColor"
      role="img"
      aria-label="kladde"
      className={className}
    >
      <path d={markPath} />
    </svg>
  );
}
