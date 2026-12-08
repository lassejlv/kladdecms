import type { SVGProps } from "react";

export function TypeIcon(props: SVGProps<SVGSVGElement>) {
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
      <path d="M5 7V5.5A1.5 1.5 0 0 1 6.5 4H17.5A1.5 1.5 0 0 1 19 5.5V7" />
      <path d="M12 4V20" />
      <path d="M9 20H15" />
    </svg>
  );
}
