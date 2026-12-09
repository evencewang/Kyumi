interface IconProps {
  size?: number
  className?: string
}

// ASME Y14.5 Profile of a Surface - a closed semicircle (arc with baseline).
export function ProfileSurface({ size = 16, className }: IconProps) {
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
      <path d="M 3 12 A 5 5 0 0 1 13 12 L 3 12 Z" />
    </svg>
  )
}
