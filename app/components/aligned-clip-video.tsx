"use client";

import { useUiTranslation } from "./ui-language-provider";
import { useEffect, useRef, useState } from 'react';
import { ClipVideo } from './clip-video';

// The video is the clock; no rendered preview file or audio generation is needed.
export function AlignedClipVideo({ audioSrc, offsetSeconds, audioDuration, ...props }: React.ComponentProps<typeof ClipVideo> & { audioSrc: string; offsetSeconds: number; audioDuration: number }) {
  const { t } = useUiTranslation();
  const [ready, setReady] = useState(false);
  const container = useRef<HTMLDivElement>(null), voice = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const video = container.current?.querySelector('video'), audio = voice.current;
    if (!video || !audio) return;
    let frame = 0, buffering = false, disposed = false, starting = false;
    const fail = () => { video.pause(); audio.pause(); props.onError?.(); };
    const sync = (seek = false) => {
      if (disposed) return;
      const time = video.currentTime - (props.start || 0) - offsetSeconds;
      if (video.paused || video.seeking || buffering || time < 0 || time >= audioDuration) { audio.pause(); return; }
      if (audio.readyState < 2 || audio.seeking) { audio.pause(); return; }
      if (seek || Math.abs(audio.currentTime - time) > .08) audio.currentTime = Math.max(0, time);
      audio.playbackRate = video.playbackRate;
      if (audio.paused && !starting) { starting = true; void audio.play().catch(cause => { if (!disposed && cause?.name !== 'AbortError') fail(); }).finally(() => { starting = false; if (disposed || video.paused || buffering) audio.pause(); }); }
    };
    const tick = () => { sync(); if (!disposed && !video.paused) frame = requestAnimationFrame(tick); };
    const play = () => { cancelAnimationFrame(frame); buffering = false; sync(true); tick(); };
    const pause = () => { audio.pause(); cancelAnimationFrame(frame); };
    const waiting = () => { buffering = true; audio.pause(); };
    const seek = () => { audio.pause(); };
    const seeked = () => sync(true);
    const hidden = () => { if (document.hidden) { video.pause(); pause(); } };
    const events = { playing: play, pause, ended: pause, waiting, seeking: seek, seeked, ratechange: seeked };
    for (const [name, listener] of Object.entries(events)) video.addEventListener(name, listener);
    document.addEventListener('visibilitychange', hidden); audio.addEventListener('error', fail);
    return () => { disposed = true; cancelAnimationFrame(frame); audio.pause(); video.pause(); for (const [name, listener] of Object.entries(events)) video.removeEventListener(name, listener); document.removeEventListener('visibilitychange', hidden); audio.removeEventListener('error', fail); };
  // Props callbacks use their latest closure when the owning player is remounted for a new snapshot.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioSrc, offsetSeconds, audioDuration, props.start, ready]);
  return <div ref={container} className="aligned-clip-video">{ready && <ClipVideo {...props} />}<audio ref={voice} src={audioSrc} preload="auto" aria-label={t("{{value0}} 配音轨", { value0: props.label })} onLoadedData={() => setReady(true)} onError={props.onError} onLoadedMetadata={event => {
    if (!Number.isFinite(event.currentTarget.duration) || Math.abs(event.currentTarget.duration - audioDuration) > .05) { container.current?.querySelector('video')?.pause(); props.onError?.(); }
  }} /></div>;
}
