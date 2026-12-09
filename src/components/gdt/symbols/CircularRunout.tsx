interface IconProps {
  size?: number
  className?: string
}

// ASME Y14.5 Circular Runout - a single arrow slanting up to the right.
export function CircularRunout({ size = 16, className }: IconProps) {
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
      className={className}
      aria-hidden="true"
    >
      <line x1={3} y1={13} x2={13} y2={3} />
      <polyline points="13,8 13,3 8,3" />
    </svg>
  )
}
