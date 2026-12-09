interface IconProps {
  size?: number
  className?: string
}

// ASME Y14.5 Profile of a Line - an open semicircle arc (half-moon opening down).
export function ProfileLine({ size = 16, className }: IconProps) {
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
      <path d="M 3 12 A 5 5 0 0 1 13 12" />
    </svg>
  )
}
