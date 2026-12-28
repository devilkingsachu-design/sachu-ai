import { useEffect, useRef, useState } from 'react';
import { BRANDING } from '../config/branding';

interface FloatingOrbPreviewProps {
  onTap: () => void;
}

/**
 * Interactive draggable mini cyan/magenta glowing orb preview when running in a browser
 * (mirrors the native Android FloatingOrbService overlay).
 */
export function FloatingOrbPreview({ onTap }: FloatingOrbPreviewProps) {
  const [pos, setPos] = useState({ x: 24, y: 120 });
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, originX: 0, originY: 0 });

  useEffect(() => {
    setPos({
      x: Math.max(20, window.innerWidth - 88),
      y: Math.max(96, Math.round(window.innerHeight * 0.42)),
    });
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      originX: pos.x,
      originY: pos.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.hypot(dx, dy) > 4) {
      dragRef.current.moved = true;
    }
    const maxX = Math.max(12, window.innerWidth - 72);
    const maxY = Math.max(12, window.innerHeight - 72);
    setPos({
      x: Math.min(maxX, Math.max(12, dragRef.current.originX + dx)),
      y: Math.min(maxY, Math.max(12, dragRef.current.originY + dy)),
    });
  };

  const handlePointerUp = () => {
    const wasMoved = dragRef.current.moved;
    dragRef.current.active = false;
    if (!wasMoved) {
      onTap();
    }
  };

  return (
    <button
      type="button"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      title={`Floating ${BRANDING.ASSISTANT_SHORT_NAME} Orb (Drag or Tap)`}
      aria-label={`Floating ${BRANDING.ASSISTANT_SHORT_NAME} orb preview`}
      className="fixed z-40 flex h-14 w-14 cursor-grab touch-none items-center justify-center overflow-hidden rounded-full border border-white/35 bg-black shadow-[0_0_24px_rgba(255,255,255,0.28),0_0_40px_rgba(165,243,252,0.2)] transition-transform duration-150 active:scale-95 active:cursor-grabbing"
      style={{
        left: `${pos.x}px`,
        top: `${pos.y}px`,
      }}
    >
      <img
        src="./logo.png"
        alt=""
        draggable={false}
        className="pointer-events-none h-full w-full rounded-full object-cover"
      />
    </button>
  );
}
