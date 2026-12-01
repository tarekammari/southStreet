'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { photoProps } from '@/lib/destination-photos';

export type LightboxPhoto = { src: string; alt: string; caption?: string };

/**
 * Full-screen photo viewer: big photo, previous / next, swipe on phones,
 * arrow keys and Esc, thumbnails underneath. Opened from the home album.
 */
export default function PhotoLightbox({ photos, index, onClose }: { photos: readonly LightboxPhoto[]; index: number; onClose: () => void }) {
  const count = photos.length;
  const [current, setCurrent] = useState(() => Math.min(Math.max(0, index), count - 1));
  const startX = useRef<number | null>(null);
  const thumbs = useRef<HTMLDivElement>(null);

  const go = useCallback((dir: -1 | 1) => setCurrent((i) => (i + dir + count) % count), [count]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      // Right-to-left page: → goes back, ← goes forward.
      else if (e.key === 'ArrowRight') go(-1);
      else if (e.key === 'ArrowLeft') go(1);
    };
    window.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [go, onClose]);

  useEffect(() => {
    thumbs.current?.querySelector<HTMLElement>(`[data-i="${current}"]`)?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }, [current]);

  if (typeof document === 'undefined' || !count) return null;
  const photo = photos[current];

  return createPortal(
    <div
      className="fixed inset-0 z-[1000] flex flex-col bg-[#0b0712] text-white select-none"
      role="dialog"
      aria-modal="true"
      aria-label="عرض الصور"
      dir="rtl"
      onClick={onClose}
    >
      <div className="flex items-center justify-between px-4 py-3" onClick={(e) => e.stopPropagation()}>
        <span className="text-sm tabular-nums text-white/80" dir="ltr">{current + 1} / {count}</span>
        <button type="button" onClick={onClose} aria-label="إغلاق" className="grid h-11 w-11 place-items-center rounded-full bg-white/10 hover:bg-white/20">
          <X className="h-6 w-6" />
        </button>
      </div>

      <div
        className="relative flex min-h-0 flex-1 items-center justify-center px-2 sm:px-16"
        onPointerDown={(e) => { startX.current = e.clientX; }}
        onPointerUp={(e) => {
          if (startX.current === null) return;
          const dx = e.clientX - startX.current;
          startX.current = null;
          // Swipe like a phone gallery (right-to-left: a swipe to the right shows the next photo).
          if (Math.abs(dx) > 40) go(dx > 0 ? 1 : -1);
        }}
      >
        <img
          key={photo.src}
          {...photoProps(photo.src, '100vw')}
          alt={photo.alt}
          className="max-h-full max-w-full rounded-lg object-contain shadow-2xl"
          draggable={false}
          onClick={(e) => e.stopPropagation()}
        />
        {count > 1 ? (
          <>
            <button type="button" aria-label="الصورة السابقة" onClick={(e) => { e.stopPropagation(); go(-1); }}
              className="absolute right-2 top-1/2 grid h-12 w-12 -translate-y-1/2 place-items-center rounded-full bg-white/15 backdrop-blur hover:bg-white/30 sm:right-4">
              <ChevronRight className="h-7 w-7" />
            </button>
            <button type="button" aria-label="الصورة التالية" onClick={(e) => { e.stopPropagation(); go(1); }}
              className="absolute left-2 top-1/2 grid h-12 w-12 -translate-y-1/2 place-items-center rounded-full bg-white/15 backdrop-blur hover:bg-white/30 sm:left-4">
              <ChevronLeft className="h-7 w-7" />
            </button>
          </>
        ) : null}
      </div>

      {photo.caption ? <p className="px-4 pt-2 text-center text-sm text-white/85" onClick={(e) => e.stopPropagation()}>{photo.caption}</p> : null}

      {count > 1 ? (
        <div ref={thumbs} className="flex gap-2 overflow-x-auto px-4 py-3" onClick={(e) => e.stopPropagation()}>
          {photos.map((p, i) => (
            <button
              key={p.src}
              type="button"
              data-i={i}
              onClick={() => setCurrent(i)}
              aria-label={p.alt}
              aria-current={i === current ? 'true' : undefined}
              className={`h-14 w-20 shrink-0 overflow-hidden rounded-md border-2 transition ${i === current ? 'border-amber-400 opacity-100' : 'border-transparent opacity-55 hover:opacity-90'}`}
            >
              <img {...photoProps(p.src, '80px')} alt="" className="h-full w-full object-cover" draggable={false} loading="lazy" />
            </button>
          ))}
        </div>
      ) : null}
    </div>,
    document.body,
  );
}
