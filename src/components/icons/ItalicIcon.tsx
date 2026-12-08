import type { SVGProps } from "react";

export function ItalicIcon(props: SVGProps<SVGSVGElement>) {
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
      <path d="M10 4H18" />
      <path d="M6 20H14" />
      <path d="M13.75 5L10.25 19" />
    </svg>
  );
}
