import type { ReactNode, SVGProps } from 'react';

/** Small stroke icons drawn for the app (16 px grid, current text color). */
function Icon({ children, size = 16, ...rest }: SVGProps<SVGSVGElement> & { size?: number; children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

type P = { size?: number; className?: string };

export const IconPlus = (p: P) => (
  <Icon {...p}>
    <path d="M8 3v10M3 8h10" />
  </Icon>
);
export const IconChanges = (p: P) => (
  <Icon {...p}>
    <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
    <path d="M8 5v4M6 7h4M6 11h4" />
  </Icon>
);
export const IconGlobe = (p: P) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="5.5" />
    <path d="M2.5 8h11M8 2.5c1.6 1.7 2.3 3.5 2.3 5.5S9.6 11.8 8 13.5C6.4 11.8 5.7 10 5.7 8S6.4 4.2 8 2.5Z" />
  </Icon>
);
export const IconFolder = (p: P) => (
  <Icon {...p}>
    <path d="M2.5 4.5a1 1 0 0 1 1-1h2.8l1.4 1.5h4.8a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1Z" />
  </Icon>
);
export const IconFile = (p: P) => (
  <Icon {...p}>
    <path d="M4 2.5h5l3 3v8H4Z" />
    <path d="M9 2.5v3h3" />
  </Icon>
);
export const IconTerminal = (p: P) => (
  <Icon {...p}>
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="m4.8 6.3 2 1.7-2 1.7M8.5 10.2h2.8" />
  </Icon>
);
export const IconSideChat = (p: P) => (
  <Icon {...p}>
    <path d="M3 4a1.5 1.5 0 0 1 1.5-1.5h7A1.5 1.5 0 0 1 13 4v5a1.5 1.5 0 0 1-1.5 1.5H7L4.2 13v-2.5H4.5A1.5 1.5 0 0 1 3 9Z" />
    <path d="M10 2.5v8" />
  </Icon>
);
export const IconTasks = (p: P) => (
  <Icon {...p}>
    <path d="M8 2.5 13.5 5 8 7.5 2.5 5Z" />
    <path d="m2.5 8 5.5 2.5L13.5 8M2.5 11 8 13.5l5.5-2.5" />
  </Icon>
);
export const IconPlan = (p: P) => (
  <Icon {...p}>
    <path d="m2.8 4.3 1 1 1.8-2M2.8 8.8l1 1 1.8-2M7.5 4.5h5.5M7.5 9h5.5M7.5 12.8h5.5M3.2 12.8h1.6" />
  </Icon>
);
export const IconCopy = (p: P) => (
  <Icon {...p}>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
  </Icon>
);
export const IconCheck = (p: P) => (
  <Icon {...p}>
    <path d="m3.5 8.5 3 3 6-7" />
  </Icon>
);
export const IconFork = (p: P) => (
  <Icon {...p}>
    <circle cx="4.5" cy="3.8" r="1.3" />
    <circle cx="4.5" cy="12.2" r="1.3" />
    <circle cx="11.5" cy="5.5" r="1.3" />
    <path d="M4.5 5.1v5.8M11.5 6.8c0 2.6-3.2 2.4-6.2 4.3" />
  </Icon>
);
export const IconPin = (p: P) => (
  <Icon {...p}>
    <path d="M9.8 2.5 13.5 6.2l-1.6.6-2.7 2.7.3 2.7-1 1L6 10l-3 3m3-3L3 7.5l1-1 2.7.3 2.7-2.7Z" />
  </Icon>
);
export const IconClose = (p: P) => (
  <Icon {...p}>
    <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" />
  </Icon>
);
export const IconStop = (p: P) => (
  <Icon {...p}>
    <rect x="4.5" y="4.5" width="7" height="7" rx="1" />
  </Icon>
);
export const IconRevert = (p: P) => (
  <Icon {...p}>
    <path d="M3 5.5h6.5a3.5 3.5 0 0 1 0 7H6" />
    <path d="M5.5 3 3 5.5 5.5 8" />
  </Icon>
);
export const IconExternal = (p: P) => (
  <Icon {...p}>
    <path d="M9 2.8h4.2V7M13 3 7.5 8.5" />
    <path d="M11.5 9.5v2.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1h2.5" />
  </Icon>
);
export const IconChevron = (p: P & { open?: boolean }) => (
  <Icon {...p} style={{ transform: p.open ? 'rotate(90deg)' : undefined, transition: 'transform 140ms ease' }}>
    <path d="m6 4 4 4-4 4" />
  </Icon>
);
export const IconUp = (p: P) => (
  <Icon {...p}>
    <path d="M8 13V3.5M4 7.5l4-4 4 4" />
  </Icon>
);
export const IconPlug = (p: P) => (
  <Icon {...p}>
    <path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2.5a3.5 3.5 0 0 1-7 0ZM8 11.5v2" />
  </Icon>
);
export const IconRefresh = (p: P) => (
  <Icon {...p}>
    <path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.8v2.4h-2.4" />
  </Icon>
);
