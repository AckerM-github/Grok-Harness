import type { ReactNode } from "react";

import { GROK_MARK_PATH, GROK_MARK_VIEWBOX } from "../lib/brand";

interface IconProps {
  size?: number;
  className?: string;
  strokeWidth?: number;
}

function Svg({
  size = 16,
  className,
  strokeWidth = 1.7,
  children,
}: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** The grok brand mark: traced from the official @grok avatar, filled with currentColor. */
export function GrokMark({ size = 16, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={GROK_MARK_VIEWBOX}
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d={GROK_MARK_PATH} fillRule="evenodd" />
    </svg>
  );
}

export function Sparkles({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M12 3.2 13.9 8l4.9 1.9-4.9 1.9L12 16.7l-1.9-4.9L5.2 9.9 10.1 8 12 3.2Z" />
      <path d="M18.4 15.4l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z" />
    </Svg>
  );
}

export function Rocket({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M12 2.6c3.6 1.9 5.5 5.3 5.5 9 0 2.5-1 4.8-2.6 6.6L12 21.4l-2.9-3.2A10.1 10.1 0 0 1 6.5 11.6c0-3.7 1.9-7.1 5.5-9Z" />
      <circle cx="12" cy="10.1" r="2" />
      <path d="M9.1 16.2 7.2 20l2.9-1.4M14.9 16.2 16.8 20l-2.9-1.4" />
    </Svg>
  );
}

export function Plus({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  );
}

export function Search({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.2-3.2" />
    </Svg>
  );
}

export function Chat({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M21 14.5a2.5 2.5 0 0 1-2.5 2.5H8l-4.5 3V5A2 2 0 0 1 5.5 3h13A2.5 2.5 0 0 1 21 5.5v9Z" />
    </Svg>
  );
}

export function Folder({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M3 7a2 2 0 0 1 2-2h4.8l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
    </Svg>
  );
}

export function Cpu({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <rect x="7" y="7" width="10" height="10" rx="1.5" />
      <rect x="4" y="4" width="16" height="16" rx="2.5" />
      <path d="M9 1.8v2.2M15 1.8v2.2M9 20v2.2M15 20v2.2M1.8 9H4M1.8 15H4M20 9h2.2M20 15h2.2" />
    </Svg>
  );
}

export function Gauge({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M20 16a8.2 8.2 0 1 0-16 0" />
      <path d="m12 16 3.2-4.2" />
      <circle cx="12" cy="16" r="1.2" />
    </Svg>
  );
}

export function Branch({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M6 3.5v11.2" />
      <circle cx="6" cy="18" r="2.5" />
      <circle cx="18" cy="6" r="2.5" />
      <path d="M18 8.5a9 9 0 0 1-9 9" />
    </Svg>
  );
}

export function Stop({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function Check({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M20 6 9 17l-5-5" />
    </Svg>
  );
}

export function FileIcon({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
      <path d="M14 2v6h6" />
    </Svg>
  );
}

export function Terminal({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M4 17l6-5-6-5" />
      <path d="M12 19h8" />
    </Svg>
  );
}

export function ArrowUp({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M12 19V5M5 12l7-7 7 7" />
    </Svg>
  );
}

export function AtSign({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <circle cx="12" cy="12" r="4" />
      <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.9 7.9" />
    </Svg>
  );
}

export function ListChecks({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M10 6h11M10 12h11M10 18h11" />
      <path d="m3.5 6 1.4 1.4L7.5 4.8M3.5 12l1.4 1.4L7.5 10.8M3.5 18l1.4 1.4L7.5 16.8" />
    </Svg>
  );
}

export function ChevronRight({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="m9 18 6-6-6-6" />
    </Svg>
  );
}

export function Minus({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M5 12h14" />
    </Svg>
  );
}

export function Square({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <rect x="5" y="5" width="14" height="14" rx="1" />
    </Svg>
  );
}

export function Alert({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M12 3.6 2.9 19.4h18.2L12 3.6Z" />
      <path d="M12 9.4v4.4" />
      <circle cx="12" cy="16.6" r=".9" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function X({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M18 6 6 18M6 6l12 12" />
    </Svg>
  );
}

export function Lock({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <rect x="4" y="10" width="16" height="11" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
    </Svg>
  );
}

export function Pencil({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </Svg>
  );
}

export function Trash({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M4 7h16M9.5 7V4.8h5V7M6.5 7l.9 12.2a1.6 1.6 0 0 0 1.6 1.5h6a1.6 1.6 0 0 0 1.6-1.5L17.5 7" />
      <path d="M10.2 11v5.6M13.8 11v5.6" />
    </Svg>
  );
}

export function BookOpen({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <path d="M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2Z" />
      <path d="M22 4h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7Z" />
    </Svg>
  );
}

export function Clock({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </Svg>
  );
}

export function Settings({ size, className, strokeWidth }: IconProps) {
  return (
    <Svg size={size} className={className} strokeWidth={strokeWidth}>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 9 19.4a1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 4.6 9a1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1Z" />
    </Svg>
  );
}

export type { IconProps };
