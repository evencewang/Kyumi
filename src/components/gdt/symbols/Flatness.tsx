interface IconProps {
  size?: number
  className?: string
}

// ASME Y14.5 Flatness - a parallelogram.
export function Flatness({ size = 16, className }: IconProps) {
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
      <polygon points="4,11 7,5 13,5 10,11" />
    </svg>
  )
}
