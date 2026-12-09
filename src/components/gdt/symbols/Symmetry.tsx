interface IconProps {
  size?: number
  className?: string
}

// ASME Y14.5 Symmetry - three stacked horizontal lines, the middle longest.
export function Symmetry({ size = 16, className }: IconProps) {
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
      <line x1={5} y1={4} x2={11} y2={4} />
      <line x1={3} y1={8} x2={13} y2={8} />
      <line x1={5} y1={12} x2={11} y2={12} />
    </svg>
  )
}
