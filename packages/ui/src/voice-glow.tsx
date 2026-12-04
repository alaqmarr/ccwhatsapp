"use client";

import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  VoiceBeam,
  getAudioContext,
  type VoiceBeamColorVariant,
  type VoiceBeamTheme,
} from "voice-glow";

export interface VoiceGlowFrameProps {
  children: React.ReactNode;
  active?: boolean;
  stream?: MediaStream | null;
  level?: number | (() => number);
  processing?: boolean;
  paused?: boolean;
  scale?: number;
  theme?: VoiceBeamTheme;
  colorVariant?: VoiceBeamColorVariant;
  className?: string;
}

export function VoiceGlowFrame({
  children,
  active = true,
  stream = null,
  level = 0,
  processing = false,
  paused = false,
  scale = 0.82,
  theme = "light",
  colorVariant = "colorful",
  className = "",
}: VoiceGlowFrameProps) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const processingMotion = useCallback(() => {
    const t = typeof performance !== "undefined" ? performance.now() : Date.now();
    return {
      gather: 1,
      offset: Math.sin(t / 380) * 1.15,
      stretch: 0.35,
      heldLevel: 0.68,
      cornerFollow: 0.25,
    };
  }, []);

  if (!mounted || !active) {
    return className ? <div className={className}>{children}</div> : <>{children}</>;
  }

  return (
    <VoiceBeam
      active={active}
      paused={paused}
      stream={stream}
      level={level}
      motion={processing ? processingMotion : null}
      scale={scale}
      theme={theme}
      colorVariant={colorVariant}
      className={className}
    >
      {children}
    </VoiceBeam>
  );
}

function isSameOriginAudioUrl(url: string): boolean {
  if (!url) return false;
  if (url.startsWith("/") || url.startsWith("blob:") || url.startsWith("data:")) {
    return true;
  }
  if (typeof window === "undefined") return false;
  try {
    const parsed = new URL(url, window.location.href);
    return parsed.origin === window.location.origin;
  } catch {
    return false;
  }
}

function formatAudioSeconds(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return "0:00";
  const rounded = Math.floor(secs);
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

function readElementDuration(audio: HTMLAudioElement): number {
  if (Number.isFinite(audio.duration) && audio.duration > 0) {
    return audio.duration;
  }
  try {
    if (audio.seekable && audio.seekable.length > 0) {
      const end = audio.seekable.end(audio.seekable.length - 1);
      if (Number.isFinite(end) && end > 0) {
        return end;
      }
    }
  } catch {
    // ignore seekable read errors
  }
  return 0;
}

const MAX_DECODE_AUDIO_BYTES = 15 * 1024 * 1024;
const VOICE_PLAY_EVENT = "cc-voice-note-play";

export interface VoiceNotePlayerProps {
  url: string;
  downloadUrl?: string;
  fileName?: string;
  colorVariant?: VoiceBeamColorVariant;
  className?: string;
}

export function VoiceNotePlayer({
  url,
  downloadUrl,
  fileName = "Voice note",
  colorVariant = "colorful",
  className = "",
}: VoiceNotePlayerProps) {
  const instanceId = useId();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const mediaSourceBoundRef = useRef(false);
  const timeDomainBufRef = useRef<Float32Array<ArrayBuffer> | null>(null);
  const isPlayingRef = useRef(false);
  const isSeekingRef = useRef(false);
  const durationDecodedUrlRef = useRef("");
  const activeUrlRef = useRef(url);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<1 | 1.5 | 2>(1);
  const [audioError, setAudioError] = useState(false);

  useEffect(() => {
    const onOtherPlay = (ev: Event) => {
      const detailId = (ev as CustomEvent<string>).detail;
      if (detailId && detailId !== instanceId && audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
      }
    };
    window.addEventListener(VOICE_PLAY_EVENT, onOtherPlay);
    return () => window.removeEventListener(VOICE_PLAY_EVENT, onOtherPlay);
  }, [instanceId]);

  useEffect(() => {
    activeUrlRef.current = url;
    isSeekingRef.current = false;
    durationDecodedUrlRef.current = "";
    setIsPlaying(false);
    isPlayingRef.current = false;
    setCurrentTime(0);
    setDuration(0);
    setAudioError(false);
  }, [url]);

  const decodeFallbackDuration = useCallback(async (targetUrl: string) => {
    if (!targetUrl || !isSameOriginAudioUrl(targetUrl)) return;
    if (durationDecodedUrlRef.current === targetUrl) return;
    durationDecodedUrlRef.current = targetUrl;

    try {
      const res = await fetch(targetUrl, { credentials: "same-origin" });
      if (!res.ok) return;
      const contentLen = Number(res.headers.get("content-length") || 0);
      if (contentLen > MAX_DECODE_AUDIO_BYTES) return;
      const arrayBuf = await res.arrayBuffer();
      if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > MAX_DECODE_AUDIO_BYTES) return;
      const ctx = getAudioContext();
      if (!ctx) return;
      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      if (
        activeUrlRef.current === targetUrl &&
        Number.isFinite(decoded.duration) &&
        decoded.duration > 0
      ) {
        setDuration((prev) =>
          Math.abs(prev - decoded.duration) > 0.05 ? decoded.duration : prev
        );
      }
    } catch {
      // ignore decode fallback errors
    }
  }, []);

  const syncDurationFromElement = useCallback(
    (audio: HTMLAudioElement, triggerDecodeIfMissing = false) => {
      const resolved = readElementDuration(audio);
      if (resolved > 0) {
        setDuration((prev) =>
          Math.abs(prev - resolved) > 0.05 ? resolved : prev
        );
        return resolved;
      }
      if (triggerDecodeIfMissing) {
        void decodeFallbackDuration(url);
      }
      return 0;
    },
    [decodeFallbackDuration, url]
  );

  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;

    const tick = () => {
      const audio = audioRef.current;
      if (audio && !isSeekingRef.current) {
        const nextTime = audio.currentTime || 0;
        setCurrentTime(nextTime);
        const resolved = readElementDuration(audio);
        if (resolved > 0) {
          setDuration((prev) =>
            Math.abs(prev - resolved) > 0.05 ? resolved : prev
          );
        }
      }
      if (isPlayingRef.current) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [isPlaying]);

  const getVoiceLevel = useCallback(() => {
    if (!isPlayingRef.current) return 0;
    const analyser = analyserRef.current;
    if (analyser) {
      if (
        !timeDomainBufRef.current ||
        timeDomainBufRef.current.length !== analyser.fftSize
      ) {
        timeDomainBufRef.current = new Float32Array(
          new ArrayBuffer(analyser.fftSize * 4)
        );
      }
      analyser.getFloatTimeDomainData(timeDomainBufRef.current);
      let sum = 0;
      const buf = timeDomainBufRef.current;
      for (let i = 0; i < buf.length; i++) {
        const sample = buf[i];
        sum += sample * sample;
      }
      const rms = Math.sqrt(sum / buf.length);
      return Math.min(1, rms * 7.5);
    }
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    return 0.22 + 0.2 * Math.abs(Math.sin(now / 230));
  }, []);

  const ensureAnalyserConnected = (audio: HTMLAudioElement) => {
    if (mediaSourceBoundRef.current) return;
    if (!isSameOriginAudioUrl(audio.currentSrc || url)) return;
    try {
      const ctx = getAudioContext();
      if (!ctx) return;
      if (ctx.state === "suspended") {
        void ctx.resume();
      }
      const source = ctx.createMediaElementSource(audio);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);
      analyser.connect(ctx.destination);
      analyserRef.current = analyser;
      mediaSourceBoundRef.current = true;
    } catch {
      analyserRef.current = null;
    }
  };

  const handleTogglePlay = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const audio = audioRef.current;
    if (!audio) return;

    if (!audio.paused) {
      audio.pause();
      return;
    }

    setAudioError(false);
    window.dispatchEvent(new CustomEvent(VOICE_PLAY_EVENT, { detail: instanceId }));
    ensureAnalyserConnected(audio);
    try {
      const ctx = getAudioContext();
      if (ctx && ctx.state === "suspended") {
        await ctx.resume();
      }
    } catch {
      // Ignore context resume errors and still attempt playback
    }
    audio.playbackRate = playbackRate;
    try {
      await audio.play();
    } catch {
      setAudioError(true);
      setIsPlaying(false);
      isPlayingRef.current = false;
    }
  };

  const cycleSpeed = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next: 1 | 1.5 | 2 =
      playbackRate === 1 ? 1.5 : playbackRate === 1.5 ? 2 : 1;
    setPlaybackRate(next);
    if (audioRef.current) {
      audioRef.current.playbackRate = next;
    }
  };

  const hasDuration = Number.isFinite(duration) && duration > 0;
  const clampedCurrent = hasDuration
    ? Math.max(0, Math.min(currentTime, duration))
    : Math.max(0, currentTime);
  const progressPct = hasDuration
    ? Math.max(0, Math.min(100, (clampedCurrent / duration) * 100))
    : 0;

  return (
    <div className={`w-full ${className}`}>
      <audio
        ref={audioRef}
        src={url}
        preload="metadata"
        onLoadedMetadata={(e) => {
          syncDurationFromElement(e.currentTarget, true);
        }}
        onDurationChange={(e) => {
          syncDurationFromElement(e.currentTarget, false);
        }}
        onLoadedData={(e) => {
          syncDurationFromElement(e.currentTarget, false);
        }}
        onCanPlay={(e) => {
          syncDurationFromElement(e.currentTarget, true);
        }}
        onProgress={(e) => {
          syncDurationFromElement(e.currentTarget, false);
        }}
        onTimeUpdate={(e) => {
          if (!isSeekingRef.current) {
            setCurrentTime(e.currentTarget.currentTime || 0);
          }
          syncDurationFromElement(e.currentTarget, false);
        }}
        onPlay={(e) => {
          isPlayingRef.current = true;
          setIsPlaying(true);
          setAudioError(false);
          syncDurationFromElement(e.currentTarget, true);
        }}
        onPause={() => {
          isPlayingRef.current = false;
          setIsPlaying(false);
        }}
        onEnded={() => {
          isPlayingRef.current = false;
          setIsPlaying(false);
          setCurrentTime(0);
        }}
        onError={() => {
          isPlayingRef.current = false;
          setIsPlaying(false);
          setAudioError(true);
        }}
        className="hidden"
      />

      <VoiceGlowFrame
        active={isPlaying}
        level={getVoiceLevel}
        scale={0.76}
        theme="light"
        colorVariant={colorVariant}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className={`rounded-xl border p-2.5 transition-colors ${
            isPlaying
              ? "bg-white border-[#008069]/35 shadow-xs"
              : "bg-white/95 border-black/10 shadow-2xs"
          }`}
        >
          <div className="relative z-10 space-y-2">
            <div className="flex items-center justify-between gap-2 text-[11px] text-[#54656f]">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[#111b21] truncate min-w-0">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  className="w-3.5 h-3.5 text-[#008069] shrink-0"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"
                  />
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3"
                  />
                </svg>
                <span className="truncate">{fileName}</span>
              </span>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={cycleSpeed}
                  title="Toggle voice note speed (1x, 1.5x, 2x)"
                  aria-label={`Playback speed ${playbackRate}x`}
                  className="cc-press min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 px-2.5 py-1 sm:px-2 sm:py-0.5 rounded bg-[#f0f2f5] hover:bg-[#e2e6ea] text-[11px] font-mono font-bold text-[#111b21] cursor-pointer"
                >
                  {playbackRate}x
                </button>
                {downloadUrl && (
                  <a
                    href={downloadUrl}
                    download={fileName}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="inline-flex items-center justify-center min-w-11 min-h-11 sm:min-w-7 sm:min-h-7 p-2 sm:p-1 rounded hover:bg-neutral-100 text-[#008069]"
                    title="Download audio"
                    aria-label="Download audio"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      className="w-3.5 h-3.5"
                      aria-hidden="true"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"
                      />
                    </svg>
                  </a>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={(e) => void handleTogglePlay(e)}
                aria-label={isPlaying ? "Pause voice note" : "Play voice note"}
                className="cc-press w-11 h-11 sm:w-9 sm:h-9 rounded-full bg-[#008069] hover:bg-[#006b57] text-white flex items-center justify-center shrink-0 cursor-pointer shadow-2xs"
              >
                {isPlaying ? (
                  <svg
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    className="w-4 h-4"
                    aria-hidden="true"
                  >
                    <rect x="6.5" y="5" width="4" height="14" rx="1" />
                    <rect x="13.5" y="5" width="4" height="14" rx="1" />
                  </svg>
                ) : (
                  <svg
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    className="w-4 h-4 translate-x-0.5"
                    aria-hidden="true"
                  >
                    <path d="M8 5.5v13l10.5-6.5L8 5.5Z" />
                  </svg>
                )}
              </button>

              <div className="min-w-0 flex-1 space-y-1">
                <div className="relative flex items-center h-9 sm:h-5 w-full select-none">
                  <div className="relative w-full h-1.5 rounded-full bg-neutral-200 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#008069]"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  <div
                    className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-[#008069] border-2 border-white shadow-xs"
                    style={{ left: `${progressPct}%` }}
                  />
                  <input
                    type="range"
                    min={0}
                    max={hasDuration ? duration : 0}
                    step="any"
                    value={hasDuration ? clampedCurrent : 0}
                    disabled={!hasDuration}
                    onPointerDown={() => {
                      isSeekingRef.current = true;
                    }}
                    onTouchStart={() => {
                      isSeekingRef.current = true;
                    }}
                    onPointerUp={() => {
                      isSeekingRef.current = false;
                    }}
                    onPointerCancel={() => {
                      isSeekingRef.current = false;
                    }}
                    onTouchEnd={() => {
                      isSeekingRef.current = false;
                    }}
                    onBlur={() => {
                      isSeekingRef.current = false;
                    }}
                    onChange={(e) => {
                      const nextVal = Number(e.target.value);
                      setCurrentTime(nextVal);
                      if (audioRef.current && Number.isFinite(nextVal)) {
                        audioRef.current.currentTime = nextVal;
                      }
                    }}
                    aria-label="Seek voice note"
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-default m-0"
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-[#54656f] tabular-nums">
                  <span>
                    {formatAudioSeconds(clampedCurrent)}
                    {hasDuration ? ` / ${formatAudioSeconds(duration)}` : ""}
                  </span>
                  {audioError ? (
                    <span className="text-rose-600 font-medium">
                      Could not play audio
                    </span>
                  ) : isPlaying ? (
                    <span className="text-[#008069] font-semibold">Playing</span>
                  ) : (
                    <span>Voice note</span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </VoiceGlowFrame>
    </div>
  );
}
