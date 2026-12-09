interface IconProps {
  size?: number
  className?: string
}

// ASME Y14.5 Perpendicularity - vertical bar meeting horizontal base.
export function Perpendicularity({ size = 16, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      className={className}
      aria-hidden="true"
    >
      <line x1={8} y1={3} x2={8} y2={12} />
      <line x1={3} y1={12} x2={13} y2={12} />
    </svg>
  )
}
