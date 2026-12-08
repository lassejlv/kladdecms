import type { SVGProps } from "react";

export function FilmIcon(props: SVGProps<SVGSVGElement>) {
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
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <path d="M8 3V21" />
      <path d="M16 3V21" />
      <path d="M3 8H8" />
      <path d="M16 8H21" />
      <path d="M3 12H8" />
      <path d="M16 12H21" />
      <path d="M3 16H8" />
      <path d="M16 16H21" />
    </svg>
  );
}
