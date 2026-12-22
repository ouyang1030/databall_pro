/** The lines of the 105 × 68 pitch, centred, inside `PITCH_VIEW`. */
export function PitchMarkings() {
  return (
    <>
      {/* Outer Grass Area */}
      <rect
        x="-56"
        y="-36"
        width="112"
        height="72"
        rx="1.5"
        fill="#18181b"
        stroke="#27272a"
        strokeWidth="0.3"
      />

      {/* Main Pitch Boundary */}
      <rect
        x="-52.5"
        y="-34"
        width="105"
        height="68"
        fill="#18181b"
        stroke="#52525b"
        strokeWidth="0.5"
      />

      {/* Center Line */}
      <line x1="0" y1="-34" x2="0" y2="34" stroke="#52525b" strokeWidth="0.5" />

      {/* Center Circle */}
      <circle
        cx="0"
        cy="0"
        r="9.15"
        fill="none"
        stroke="#52525b"
        strokeWidth="0.5"
      />
      <circle cx="0" cy="0" r="0.35" fill="#52525b" />

      {/* Penalty Areas */}
      <rect
        x="-52.5"
        y="-20.16"
        width="16.5"
        height="40.32"
        fill="none"
        stroke="#52525b"
        strokeWidth="0.5"
      />
      <rect
        x="36"
        y="-20.16"
        width="16.5"
        height="40.32"
        fill="none"
        stroke="#52525b"
        strokeWidth="0.5"
      />

      {/* Goal Areas */}
      <rect
        x="-52.5"
        y="-9.16"
        width="5.5"
        height="18.32"
        fill="none"
        stroke="#52525b"
        strokeWidth="0.5"
      />
      <rect
        x="47"
        y="-9.16"
        width="5.5"
        height="18.32"
        fill="none"
        stroke="#52525b"
        strokeWidth="0.5"
      />

      {/* Penalty Spots */}
      <circle cx="-41.5" cy="0" r="0.35" fill="#52525b" />
      <circle cx="41.5" cy="0" r="0.35" fill="#52525b" />

      {/* Penalty Arcs */}
      <path
        d="M -36.0 -7.31 A 9.15 9.15 0 0 1 -36.0 7.31"
        fill="none"
        stroke="#52525b"
        strokeWidth="0.5"
      />
      <path
        d="M 36.0 -7.31 A 9.15 9.15 0 0 0 36.0 7.31"
        fill="none"
        stroke="#52525b"
        strokeWidth="0.5"
      />

      {/* Goal Nets (Dashed) */}
      <rect
        x="-54.5"
        y="-3.66"
        width="2"
        height="7.32"
        fill="none"
        stroke="#3f3f46"
        strokeWidth="0.4"
        strokeDasharray="0.6,0.6"
      />
      <rect
        x="52.5"
        y="-3.66"
        width="2"
        height="7.32"
        fill="none"
        stroke="#3f3f46"
        strokeWidth="0.4"
        strokeDasharray="0.6,0.6"
      />
    </>
  )
}
