interface IconProps {
  size?: number
  className?: string
}

// ASME Y14.5 Parallelism - two parallel diagonal lines.
export function Parallelism({ size = 16, className }: IconProps) {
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
      <line x1={4} y1={12} x2={9} y2={4} />
      <line x1={8} y1={12} x2={13} y2={4} />
    </svg>
  )
}
