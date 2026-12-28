/**
 * Circular holographic core avatar badge representing SACHU AI on chat cards and modals.
 */
export function OrbAvatar({ size = 28 }: { size?: number }) {
  return (
    <div
      className="flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-cyan-200/35 bg-black shadow-[0_0_12px_rgba(165,243,252,0.2)]"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <img
        src="./logo.png"
        alt=""
        width={size}
        height={size}
        draggable={false}
        className="h-full w-full scale-110 object-cover"
      />
    </div>
  );
}
