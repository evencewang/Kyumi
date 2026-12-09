interface IconProps {
  size?: number
  className?: string
}

// ASME Y14.5 Position - a cross with a circle centered on its intersection.
export function Position({ size = 16, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx={8} cy={8} r={3.5} />
      <line x1={8} y1={2} x2={8} y2={14} />
      <line x1={2} y1={8} x2={14} y2={8} />
    </svg>
  )
}
