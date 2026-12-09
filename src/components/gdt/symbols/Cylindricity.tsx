interface IconProps {
  size?: number
  className?: string
}

// ASME Y14.5 Cylindricity - a circle bracketed by two tangent lines.
export function Cylindricity({ size = 16, className }: IconProps) {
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
      <line x1={3} y1={3} x2={6} y2={13} />
      <line x1={13} y1={3} x2={10} y2={13} />
      <circle cx={8} cy={8} r={3.2} />
    </svg>
  )
}
