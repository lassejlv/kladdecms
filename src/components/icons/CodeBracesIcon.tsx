import type { SVGProps } from "react";

export function CodeBracesIcon(props: SVGProps<SVGSVGElement>) {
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
      <path d="M8 4H7a2 2 0 0 0-2 2V9a3 3 0 0 1-2 3a3 3 0 0 1 2 3V18a2 2 0 0 0 2 2H8" />
      <path d="M16 4H17a2 2 0 0 1 2 2V9a3 3 0 0 0 2 3a3 3 0 0 0-2 3V18a2 2 0 0 1-2 2H16" />
      <path d="M10 12h0" />
      <path d="M14 12h0" />
    </svg>
  );
}
