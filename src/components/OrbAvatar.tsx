/**
 * Circular brushed-silver ring & glowing core logo badge representing SACHU AI on chat cards and modals.
 * Renders a dim, lifeless #16181d silhouette (opacity 0.2) when Master Power is OFF.
 */
export function OrbAvatar({ size = 28, offline = false }: { size?: number; offline?: boolean }) {
  if (offline) {
    return (
      <div
        className="flex shrink-0 items-center justify-center rounded-full border border-[#16181d] bg-[#16181d] opacity-20"
        style={{ width: size, height: size }}
        aria-hidden="true"
      />
    );
  }

  return (
    <div
      className="flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/25 bg-black shadow-[0_0_14px_rgba(255,255,255,0.18)]"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <img
        src="./logo.png"
        alt="SACHU AI"
        width={size}
        height={size}
        draggable={false}
        className="h-full w-full rounded-full object-cover"
      />
    </div>
  );
}
