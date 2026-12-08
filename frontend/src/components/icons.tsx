import type { ReactNode, SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement> & { size?: number }

function Icon({ size = 16, children, ...props }: IconProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  )
}

export const RefreshIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M20.5 12a8.5 8.5 0 1 1-2.5-6" />
    <path d="M20.5 3.5V9H15" />
  </Icon>
)

export const CloseIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Icon>
)

export const DownloadIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12 3.5v11" />
    <path d="m7 10 5 5 5-5" />
    <path d="M4.5 20h15" />
  </Icon>
)

export const FadersIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 6h16M4 12h16M4 18h16" />
    <rect x="13" y="3.5" width="3" height="5" rx="1" fill="currentColor" />
    <rect x="6.5" y="9.5" width="3" height="5" rx="1" fill="currentColor" />
    <rect x="15" y="15.5" width="3" height="5" rx="1" fill="currentColor" />
  </Icon>
)

export const TrashIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 7h16" />
    <path d="M9.5 7V4.5h5V7" />
    <path d="m6 7 1 13h10l1-13" />
    <path d="M10 11v5.5M14 11v5.5" />
  </Icon>
)

export const SearchIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="m20 20-4.8-4.8" />
  </Icon>
)

export const EjectIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12 4.5 4.5 13h15z" />
    <path d="M4.5 18.5h15" />
  </Icon>
)

export const ChevronIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="m9 5.5 6.5 6.5L9 18.5" />
  </Icon>
)

export const ArrowDownIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12 5v14" />
    <path d="m6.5 13.5 5.5 5.5 5.5-5.5" />
  </Icon>
)

export const CheckIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </Icon>
)

export const AlertIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7.5v5.5" />
    <path d="M12 16.5v.01" />
  </Icon>
)

export const ResetIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4.5 9.5h10a5 5 0 0 1 0 10H9" />
    <path d="m8.5 5.5-4 4 4 4" />
  </Icon>
)

export const PlusIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12 5v14M5 12h14" />
  </Icon>
)

export const ExternalIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M14 4.5h5.5V10" />
    <path d="M19.5 4.5 11 13" />
    <path d="M18 14v4.5a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1H10" />
  </Icon>
)

export const PencilIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M14.5 5.5 18.5 9.5" />
    <path d="M4.5 19.5 5.5 15 16 4.5a1.4 1.4 0 0 1 2 0l1.5 1.5a1.4 1.4 0 0 1 0 2L9 18.5z" />
  </Icon>
)

export const PowerIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12 3.5v8" />
    <path d="M7 6.5a7.5 7.5 0 1 0 10 0" />
  </Icon>
)

/** Load into memory: the eject symbol the other way up. */
export const LoadIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4.5 5.5h15" />
    <path d="M12 19.5 4.5 11h15z" />
  </Icon>
)

export const GlobeIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M3.5 12h17" />
    <path d="M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5S9.6 5.8 12 3.5z" />
  </Icon>
)

export const UploadIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12 15.5v-11" />
    <path d="m7 9 5-5 5 5" />
    <path d="M4.5 20h15" />
  </Icon>
)

export const SpinnerIcon = ({ className = '', ...props }: IconProps) => (
  <Icon {...props} className={`motion-safe:animate-spin ${className}`}>
    <path d="M20.5 12a8.5 8.5 0 1 1-8.5-8.5" />
  </Icon>
)

/** Benchmark: a speedometer. */
export const GaugeIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4.3 17.5a8.5 8.5 0 1 1 15.4 0" />
    <path d="m12 14 4-4.5" />
    <circle cx="12" cy="14" r="1.4" fill="currentColor" stroke="none" />
  </Icon>
)

/** Pinned in memory: a push pin. */
export const PinIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8.5 3.5h7" />
    <path d="M10 3.5v5L6.5 13h11L14 8.5v-5" />
    <path d="M12 13v7.5" />
  </Icon>
)

export const HeartIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12 19.5s-7.5-4.4-7.5-9.6A4 4 0 0 1 12 8a4 4 0 0 1 7.5 1.9c0 5.2-7.5 9.6-7.5 9.6z" />
  </Icon>
)

/** Every server at once: a grid of four. */
export const GridIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
  </Icon>
)

/** Copy to the clipboard: two sheets. */
export const CopyIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2" />
    <path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5" />
  </Icon>
)

/** A second name for a model: a sheet behind one with a plus. */
export const DuplicateIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M15.5 4H6a2 2 0 0 0-2 2v9.5" />
    <rect x="8" y="8" width="12" height="12" rx="2" />
    <path d="M14 11.5v5M11.5 14h5" />
  </Icon>
)

export const ArrowRightIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4.5 12h15" />
    <path d="m13.5 6 6 6-6 6" />
  </Icon>
)

/** Expert mode: a toggle switch. */
export const ToggleIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.5" y="6.5" width="19" height="11" rx="5.5" />
    <circle cx="16" cy="12" r="2.7" fill="currentColor" stroke="none" />
  </Icon>
)
