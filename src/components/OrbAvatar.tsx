/**
 * Circular orbital SVG avatar representing the Sachu AI core inside chat cards.
 */
export function OrbAvatar({ size = 28 }: { size?: number }) {
  return (
    <div
      className="flex shrink-0 items-center justify-center rounded-full border border-cyan-200/30 bg-[#080d14]"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg
        width={size * 0.72}
        height={size * 0.72}
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <ellipse
          cx="12"
          cy="12"
          rx="9.5"
          ry="4.2"
          transform="rotate(-26 12 12)"
          stroke="rgba(165, 243, 252, 0.78)"
          strokeWidth="1.2"
        />
        <ellipse
          cx="12"
          cy="12"
          rx="9.5"
          ry="4.2"
          transform="rotate(34 12 12)"
          stroke="rgba(226, 232, 240, 0.55)"
          strokeWidth="1"
        />
        <circle cx="12" cy="12" r="3.4" fill="#E0F7FF" />
        <circle cx="12" cy="12" r="1.8" fill="#FFFFFF" />
      </svg>
    </div>
  );
}
