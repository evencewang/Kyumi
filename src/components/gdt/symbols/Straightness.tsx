interface IconProps {
  size?: number
  className?: string
}

// ASME Y14.5 Straightness - a single horizontal line.
export function Straightness({ size = 16, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      className={className}
      aria-hidden="true"
    >
      <line x1={3} y1={8} x2={13} y2={8} />
    </svg>
  )
}
