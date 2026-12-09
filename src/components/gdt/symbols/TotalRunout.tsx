interface IconProps {
  size?: number
  className?: string
}

// ASME Y14.5 Total Runout - two parallel arrows slanting up to the right.
export function TotalRunout({ size = 16, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <line x1={2} y1={12} x2={10} y2={4} />
      <polyline points="10,8 10,4 6,4" />
      <line x1={6} y1={14} x2={14} y2={6} />
      <polyline points="14,10 14,6 10,6" />
    </svg>
  )
}
