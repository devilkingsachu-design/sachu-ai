/**
 * Circular brushed-silver ring & glowing core logo badge representing SACHU AI on chat cards and modals.
 * Smoothly brightens over 1.2s on Power-On and dims to grayscale opacity 0.35 over 1.0s on Power-Off.
 */
export function OrbAvatar({ size = 28, offline = false }: { size?: number; offline?: boolean }) {
  return (
    <div
      className={`flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-black transition-[opacity,border-color,box-shadow] ease-[cubic-bezier(0.33,1,0.68,1)] ${
        offline
          ? 'duration-1000 border border-[#64748b]/60 opacity-[0.35] shadow-[0_0_8px_rgba(100,116,139,0.22)]'
          : 'duration-[1200ms] border border-white/25 opacity-100 shadow-[0_0_14px_rgba(255,255,255,0.18)]'
      }`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <img
        src="./logo.png"
        alt="SACHU AI"
        width={size}
        height={size}
        draggable={false}
        className={`h-full w-full rounded-full object-cover transition-[filter] ease-[cubic-bezier(0.33,1,0.68,1)] ${
          offline ? 'duration-1000 grayscale brightness-75 contrast-90' : 'duration-[1200ms] grayscale-0 brightness-100 contrast-100'
        }`}
      />
    </div>
  );
}
