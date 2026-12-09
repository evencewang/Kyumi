interface IconProps {
  size?: number
  className?: string
}

// ASME Y14.5 Circularity / Roundness - a simple circle.
export function Circularity({ size = 16, className }: IconProps) {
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
      <circle cx={8} cy={8} r={4.5} />
    </svg>
  )
}
