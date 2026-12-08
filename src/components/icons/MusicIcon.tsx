import type { SVGProps } from "react";

export function MusicIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width="24"
      height="24"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <circle cx="7" cy="17" r="2" />
      <circle cx="17" cy="15" r="2" />
      <path d="M9 17V7l10-2V15" />
    </svg>
  );
}
