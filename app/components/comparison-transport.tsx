"use client";

import { useUiTranslation } from "./ui-language-provider";
import { Pause, Play, RotateCcw, Volume2 } from 'lucide-react';
import { RefObject, useEffect, useRef, useState } from 'react';

export function ComparisonTransport({ first, second }: {
  first: RefObject<HTMLVideoElement | null>; second: RefObject<HTMLVideoElement | null>;
}) {
  const { t } = useUiTranslation();
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [audio, setAudio] = useState('A');
  const [volume, setVolume] = useState(0.8);
  const [error, setError] = useState('');
  const control = useRef<{ seek: (time: number) => void; play: () => void; pause: () => void } | null>(null);

  useEffect(() => {
    const videos = [first.current, second.current];
    if (!videos[0] || !videos[1]) return;
    const pair = videos as [HTMLVideoElement, HTMLVideoElement];
    let active = false;
    let initialized = false;
    let disposed = false;
    let sequence = 0;
    let frame = 0;
    let end = 0;
    let position = 0;
    let master = pair[0];
    const pause = () => {
      active = false;
      sequence += 1;
      cancelAnimationFrame(frame);
      pair.forEach((video) => video.pause());
      setPlaying(false);
    };
    const fail = () => { pause(); setError('对比播放失败，请检查预览文件后重试'); };
    const start = () => {
      const request = ++sequence;
      active = true;
      setPlaying(true);
      setError('');
      pair.forEach((video) => {
        if (position < video.duration) void video.play().catch(() => {
          if (!disposed && active && request === sequence) fail();
        });
      });
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(tick);
    };
    const seek = (next: number) => {
      const resume = active;
      pause();
      position = Math.max(0, Math.min(end, next));
      pair.forEach((video) => { video.currentTime = Math.min(position, video.duration); });
      setTime(position);
      if (resume && position < end) start();
    };
    // The longer clip owns the clock; a shorter clip retains its decoded end frame.
    const tick = () => {
      if (!active || disposed) return;
      position = master.currentTime;
      const follower = pair.find((video) => video !== master)!;
      const target = Math.min(position, follower.duration);
      if (Math.abs(follower.currentTime - target) > 0.1) follower.currentTime = target;
      if (position >= follower.duration) follower.pause();
      setTime(position);
      if (master.ended || position >= end) { pause(); return; }
      frame = requestAnimationFrame(tick);
    };
    const ready = () => {
      if (!pair.every((video) => Number.isFinite(video.duration) && video.duration > 0)) return;
      end = Math.max(...pair.map((video) => video.duration));
      master = pair[0].duration >= pair[1].duration ? pair[0] : pair[1];
      setDuration(end);
      if (!initialized) { initialized = true; seek(pair[0].currentTime); }
    };
    control.current = {
      seek,
      pause,
      play: () => { if (!initialized) return; if (position >= end - 0.02) seek(0); start(); },
    };
    pair.forEach((video) => {
      video.pause();
      video.addEventListener('loadedmetadata', ready);
      video.addEventListener('durationchange', ready);
      video.addEventListener('error', fail);
    });
    ready();
    return () => {
      disposed = true;
      active = false;
      sequence += 1;
      cancelAnimationFrame(frame);
      pair.forEach((video) => {
        video.pause();
        video.removeEventListener('loadedmetadata', ready);
        video.removeEventListener('durationchange', ready);
        video.removeEventListener('error', fail);
      });
      control.current = null;
    };
  }, [first, second]);

  useEffect(() => {
    [first.current, second.current].forEach((video, index) => {
      if (video) { video.muted = audio !== (index === 0 ? 'A' : 'B'); video.volume = volume; }
    });
  }, [audio, volume, first, second]);

  return <div className="comparison-transport" aria-label={t("联动播放控制")}>
    <button disabled={!duration} title={playing ? t("暂停对比") : t("播放对比")} aria-label={playing ? t("暂停对比") : t("播放对比")}
      onClick={() => playing ? control.current?.pause() : control.current?.play()}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
    <button disabled={!duration} title={t("对比回到起点")} aria-label={t("对比回到起点")} onClick={() => control.current?.seek(0)}><RotateCcw size={16} /></button>
    <input aria-label={t("对比进度")} type="range" min={0} max={duration || 1} step={0.01} value={time} disabled={!duration}
      onChange={(event) => control.current?.seek(Number(event.target.value))} />
    <output>{time.toFixed(1)} / {duration.toFixed(1)} s</output>
    <Volume2 size={15} aria-hidden="true" />
    <select aria-label={t("对比音轨")} value={audio} onChange={(event) => setAudio(event.target.value)}>
      <option value="A">{t("A 音轨")}</option><option value="B">{t("B 音轨")}</option><option value="none">{t("静音")}</option>
    </select>
    <input className="comparison-volume" aria-label={t("对比音量")} type="range" min={0} max={1} step={0.05} value={volume} onChange={(event) => setVolume(Number(event.target.value))} />
    {error && <span className="field-error" role="alert">{t(error)}</span>}
  </div>;
}
