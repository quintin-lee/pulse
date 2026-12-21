import type { JSX } from "preact";

interface IconProps {
  size?: number;
  className?: string;
}

function SvgIcon({
  size = 14,
  className,
  children,
}: IconProps & { children: JSX.Element | JSX.Element[] }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      style={{ flexShrink: 0, display: "inline-block" }}
    >
      {children}
    </svg>
  );
}

export function IconPlay({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none" />
    </SvgIcon>
  );
}

export function IconPause({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" />
      <rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" />
    </SvgIcon>
  );
}

export function IconStep({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <polygon points="5 5 14 12 5 19 5 5" fill="currentColor" stroke="none" />
      <line x1="18" y1="5" x2="18" y2="19" />
    </SvgIcon>
  );
}

export function IconReset({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <polyline points="3 3 3 8 8 8" />
    </SvgIcon>
  );
}

export function IconFolder({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <path d="M3 7v11a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-7l-2-2H5a2 2 0 0 0-2 2z" />
    </SvgIcon>
  );
}

export function IconCompile({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
      <line x1="14" y1="4" x2="10" y2="20" />
    </SvgIcon>
  );
}

export function IconChip({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <rect x="6" y="6" width="12" height="12" rx="2" />
      <rect x="9" y="9" width="6" height="6" />
      <line x1="9" y1="2" x2="9" y2="6" />
      <line x1="15" y1="2" x2="15" y2="6" />
      <line x1="9" y1="18" x2="9" y2="22" />
      <line x1="15" y1="18" x2="15" y2="22" />
      <line x1="2" y1="9" x2="6" y2="9" />
      <line x1="2" y1="15" x2="6" y2="15" />
      <line x1="18" y1="9" x2="22" y2="9" />
      <line x1="18" y1="15" x2="22" y2="15" />
    </SvgIcon>
  );
}

export function IconClock({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15.5 14" />
    </SvgIcon>
  );
}

export function IconBoard({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <circle cx="7.5" cy="9.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="11.5" cy="9.5" r="1" fill="currentColor" stroke="none" />
      <rect x="7" y="13" width="10" height="3" rx="0.5" />
    </SvgIcon>
  );
}

export function IconChevronDown({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <polyline points="6 9 12 15 18 9" />
    </SvgIcon>
  );
}

export function IconChevronUp({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <polyline points="18 15 12 9 6 15" />
    </SvgIcon>
  );
}

export function IconClose({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </SvgIcon>
  );
}

export function IconSearch({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <circle cx="11" cy="11" r="7" />
      <line x1="20" y1="20" x2="16.2" y2="16.2" />
    </SvgIcon>
  );
}

export function IconPin({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <circle cx="12" cy="12" r="4" />
      <line x1="12" y1="2" x2="12" y2="8" />
      <line x1="12" y1="16" x2="12" y2="22" />
      <line x1="2" y1="12" x2="8" y2="12" />
      <line x1="16" y1="12" x2="22" y2="12" />
    </SvgIcon>
  );
}

export function IconSliders({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <line x1="4" y1="21" x2="4" y2="14" />
      <line x1="4" y1="10" x2="4" y2="3" />
      <line x1="12" y1="21" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12" y2="3" />
      <line x1="20" y1="21" x2="20" y2="16" />
      <line x1="20" y1="12" x2="20" y2="3" />
      <line x1="1" y1="14" x2="7" y2="14" />
      <line x1="9" y1="8" x2="15" y2="8" />
      <line x1="17" y1="16" x2="23" y2="16" />
    </SvgIcon>
  );
}

export function IconCheck({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <polyline points="20 6 9 17 4 12" />
    </SvgIcon>
  );
}

export function IconDownload({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </SvgIcon>
  );
}

export function IconUpload({ size }: IconProps) {
  return (
    <SvgIcon size={size}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </SvgIcon>
  );
}
