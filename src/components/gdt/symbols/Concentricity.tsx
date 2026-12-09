interface IconProps {
  size?: number
  className?: string
}

// ASME Y14.5 Concentricity - two concentric circles.
export function Concentricity({ size = 16, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      className={className}
      aria-hidden="true"
    >
      <circle cx={8} cy={8} r={5.5} />
      <circle cx={8} cy={8} r={2.5} />
    </svg>
  )
}
