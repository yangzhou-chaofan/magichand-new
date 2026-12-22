import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement> & { size?: number }

function base({ size = 16, ...props }: IconProps) {
  return {
    width: size,
    height: size,
    viewBox: '0 0 20 20',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.35,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    ...props,
  }
}

export function PlusIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M10 4.2v11.6M4.2 10h11.6" />
    </svg>
  )
}

export function ArrowUpIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M10 15.5v-11M5.6 8.9 10 4.5l4.4 4.4" />
    </svg>
  )
}

export function PaperclipIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M13.9 6.7 7.6 13a2.3 2.3 0 0 1-3.2-3.2l7-7a3.5 3.5 0 0 1 5 5l-7.2 7.2a4.7 4.7 0 0 1-6.6-6.6l6.2-6.2" />
    </svg>
  )
}

export function CloseIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="m4.6 4.6 10.8 10.8M15.4 4.6 4.6 15.4" />
    </svg>
  )
}

export function TreeIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="4.2" cy="10" r="2" />
      <circle cx="15.6" cy="4.8" r="1.5" />
      <circle cx="15.6" cy="15.2" r="1.5" />
      <circle cx="10.2" cy="10" r="1.3" />
      <path d="M6.2 10h2.7M11.5 10c1.7 0 1.6-5.2 2.6-5.2M11.5 10c1.7 0 1.6 5.2 2.6 5.2" />
    </svg>
  )
}

export function GridIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="4" y="4" width="4.6" height="4.6" rx=".7" />
      <rect x="11.4" y="4" width="4.6" height="4.6" rx=".7" />
      <rect x="4" y="11.4" width="4.6" height="4.6" rx=".7" />
      <rect x="11.4" y="11.4" width="4.6" height="4.6" rx=".7" />
    </svg>
  )
}

export function CheckIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="m4.2 10.4 3.6 3.6 8-8" />
    </svg>
  )
}

export function WarningIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M10 3.6 17 16H3L10 3.6Z" />
      <path d="M10 8.3v3.8M10 14.1v.1" />
    </svg>
  )
}

export function EditIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M12.6 4.6 15.4 7.4 7.8 15H5v-2.8l7.6-7.6Z" />
      <path d="m11.2 6 2.8 2.8" />
    </svg>
  )
}

export function CopyIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="7" y="7" width="9" height="9" rx="1.4" />
      <path d="M13 7V5.4A1.4 1.4 0 0 0 11.6 4H5.4A1.4 1.4 0 0 0 4 5.4v6.2A1.4 1.4 0 0 0 5.4 13H7" />
    </svg>
  )
}

export function StopIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="5.2" y="5.2" width="9.6" height="9.6" rx="1.6" />
    </svg>
  )
}

export function PlayIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M6.6 4.4 15.4 10l-8.8 5.6V4.4Z" />
    </svg>
  )
}

export function RetryIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M15.7 6.7A6.2 6.2 0 1 0 16.1 11" />
      <path d="M15.9 3.4v3.6h-3.6" />
    </svg>
  )
}

export function ArchiveIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="3.2" y="4" width="13.6" height="3.8" rx="1" />
      <path d="M4.8 7.8v6.7A1.5 1.5 0 0 0 6.3 16h7.4a1.5 1.5 0 0 0 1.5-1.5V7.8M8 11.6h4" />
    </svg>
  )
}

export function RestoreIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4.4 7.2A6.2 6.2 0 1 1 4 10.5" />
      <path d="M4.2 3.6v3.8h3.8" />
    </svg>
  )
}

export function TrashIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4.6 6.2h10.8M8.2 6.2V4.7c0-.5.4-.9.9-.9h1.8c.5 0 .9.4.9.9v1.5" />
      <path d="M5.8 6.2l.7 8.2c.1.7.7 1.2 1.4 1.2h4.2c.7 0 1.3-.5 1.4-1.2l.7-8.2M8.5 9v3.7M11.5 9v3.7" />
    </svg>
  )
}

export function RuntimeIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="10" cy="10" r="6.3" />
      <circle cx="10" cy="10" r="2.1" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function FilterIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M3.6 4.8h12.8L11.7 10v4.2l-3.4 1.6V10L3.6 4.8Z" />
    </svg>
  )
}

export function SubtreeIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="10" cy="10" r="4.8" />
      <circle cx="10" cy="10" r="1.5" fill="currentColor" stroke="none" />
      <path d="M10 2.9v2.3M10 14.8v2.3M2.9 10h2.3M14.8 10h2.3" />
    </svg>
  )
}

export function GanttIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="3.4" y="4.2" width="7.2" height="2.6" rx="1.3" />
      <rect x="7.2" y="8.7" width="8.4" height="2.6" rx="1.3" />
      <rect x="5" y="13.2" width="6.2" height="2.6" rx="1.3" />
    </svg>
  )
}

export function ExpandIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M12.2 3.8h4v4M16.2 3.8 11 9M7.8 16.2h-4v-4M3.8 16.2 9 11" />
    </svg>
  )
}

export function CollapseIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M11 9h4.6v4.6M15.6 9 10 14.6M9 11H4.4V6.4M4.4 11 10 5.4" />
    </svg>
  )
}

export function MonitorIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="2.8" y="4" width="14.4" height="9.6" rx="1.6" />
      <path d="M7.4 16.4h5.2M10 13.6v2.8" />
    </svg>
  )
}

export function MoonIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M16.1 12.2A6.6 6.6 0 0 1 7.8 3.9 6.9 6.9 0 1 0 16.1 12.2Z" />
    </svg>
  )
}

export function SunIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="10" cy="10" r="3.2" />
      <path d="M10 3v1.6M10 15.4V17M3 10h1.6M15.4 10H17M5 5l1.2 1.2M13.8 13.8 15 15M15 5l-1.2 1.2M6.2 13.8 5 15" />
    </svg>
  )
}
