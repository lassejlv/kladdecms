import type { SVGProps } from "react";

export function HashtagIcon(props: SVGProps<SVGSVGElement>) {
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
      <path d="M11 3L7 21" />
      <path d="M17 3L13 21" />
      <path d="M4 9H20" />
      <path d="M4 15H20" />
    </svg>
  );
}
