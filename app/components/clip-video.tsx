"use client";

import { useEffect, useRef } from 'react';

export function ClipVideo({ src, label, start = 0, end, muted = false, controls = true, autoPlay = false, onFinish, onPosition, onError, onPlayingChange, onReady }: {
  src: string; label: string; start?: number; end?: number; muted?: boolean; controls?: boolean; autoPlay?: boolean;
  onFinish?: () => void; onPosition?: (time: number) => void; onError?: () => void; onPlayingChange?: (playing: boolean) => void;
  onReady?: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const frame = useRef(0), finished = useRef(false);
  const latest = useRef({ end, onFinish, onPosition }); latest.current = { end, onFinish, onPosition };
  const finish = () => {
    if (finished.current) return;
    finished.current = true; video.current?.pause(); cancelAnimationFrame(frame.current);
    latest.current.onFinish?.();
  };
  const tick = () => {
    const element = video.current;
    if (!element || element.paused) return;
    if (latest.current.end !== undefined && element.currentTime >= latest.current.end) { finish(); return; }
    frame.current = requestAnimationFrame(tick);
  };
  useEffect(() => {
    const hide = () => { if (document.hidden) video.current?.pause(); };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); cancelAnimationFrame(frame.current); video.current?.pause(); };
  }, []);
  return <video ref={video} src={src} controls={controls} muted={muted} preload={onReady ? 'auto' : 'metadata'} aria-label={label}
    onLoadedMetadata={event => {
      if (!Number.isFinite(event.currentTarget.duration) || start >= event.currentTarget.duration || (end !== undefined && end > event.currentTarget.duration + .05)) { onError?.(); return; }
      event.currentTarget.currentTime = start; if (autoPlay) void event.currentTarget.play().catch(() => onError?.());
    }}
    onPlay={event => { finished.current = false; if (event.currentTarget.currentTime < start - .000001 || (end !== undefined && event.currentTarget.currentTime >= end)) event.currentTarget.currentTime = start; onPlayingChange?.(true); cancelAnimationFrame(frame.current); tick(); }}
    onPause={() => { cancelAnimationFrame(frame.current); if (!finished.current) onPlayingChange?.(false); }} onEnded={finish} onError={onError}
    onLoadedData={event => { if (event.currentTarget.currentTime >= start - .000001 && event.currentTarget.readyState >= 2) onReady?.(); }}
    onSeeked={event => { if (event.currentTarget.readyState >= 2) onReady?.(); }}
    // Chromium reports source time rounded to microseconds; exact fractional frame comparisons can seek forever.
    onSeeking={event => { if (event.currentTarget.currentTime < start - .000001) event.currentTarget.currentTime = start; if (end !== undefined && event.currentTarget.currentTime > end + .000001) event.currentTarget.currentTime = end; }}
    onTimeUpdate={event => latest.current.onPosition?.(event.currentTarget.currentTime)} />;
}
