import React, { useState, useEffect, useRef } from 'react';
import { Play, Pause, Volume2, VolumeX, Type } from 'lucide-react';
import { useI18n } from "../lib/i18n";

interface AudioPlayerProps {
  audioUrl: string | null;
  onTimeUpdate: (time: number) => void;
  onDurationChange: (duration: number) => void;
  seekTime?: number | null;
  subtitleFontScale: number;
  onSubtitleFontScaleChange: (scale: number) => void;
}

const MIN_SUBTITLE_SCALE = 0.7;
const MAX_SUBTITLE_SCALE = 1.6;
const SUBTITLE_SCALE_STEP = 0.05;

export function AudioPlayer({
  audioUrl,
  onTimeUpdate,
  onDurationChange,
  seekTime,
  subtitleFontScale,
  onSubtitleFontScaleChange,
}: AudioPlayerProps) {
  const { t } = useI18n();
  const audioRef = useRef<HTMLAudioElement>(null);
  const closePopoverTimerRef = useRef<number | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [activePopover, setActivePopover] = useState<'volume' | 'subtitle' | null>(null);

  useEffect(() => {
    if (seekTime !== undefined && seekTime !== null && audioRef.current) {
      audioRef.current.currentTime = seekTime;
      setCurrentTime(seekTime);
    }
  }, [seekTime]);

  useEffect(() => {
    if (audioRef.current) {
      if (isPlaying) {
        audioRef.current.play().catch(() => setIsPlaying(false));
      } else {
        audioRef.current.pause();
      }
    }
  }, [isPlaying]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = isMuted ? 0 : volume;
    }
  }, [volume, isMuted]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  useEffect(() => {
    return () => {
      if (closePopoverTimerRef.current !== null) {
        window.clearTimeout(closePopoverTimerRef.current);
      }
    };
  }, []);

  const handleTimeUpdate = () => {
    if (audioRef.current) {
      setCurrentTime(audioRef.current.currentTime);
      onTimeUpdate(audioRef.current.currentTime);
    }
  };

  const handleLoadedMetadata = () => {
    if (audioRef.current) {
      setDuration(audioRef.current.duration);
      onDurationChange(audioRef.current.duration);
      audioRef.current.playbackRate = playbackRate;
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const time = Number(e.target.value);
    if (audioRef.current) {
      audioRef.current.currentTime = time;
      setCurrentTime(time);
      onTimeUpdate(time);
    }
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setVolume(Number(e.target.value));
    if (isMuted) setIsMuted(false);
  };

  const formatTime = (time: number) => {
    const minutes = Math.floor(time / 60);
    const seconds = Math.floor(time % 60);
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  };

  const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];

  const handleCyclePlaybackRate = () => {
    const currentIndex = speeds.findIndex((speed) => speed === playbackRate);
    const nextIndex = (currentIndex + 1) % speeds.length;
    setPlaybackRate(speeds[nextIndex]);
  };

  const applySubtitleScale = (nextScale: number) => {
    const clamped = Math.max(MIN_SUBTITLE_SCALE, Math.min(MAX_SUBTITLE_SCALE, nextScale));
    onSubtitleFontScaleChange(Number(clamped.toFixed(2)));
  };

  const handleSubtitleScaleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    applySubtitleScale(Number(e.target.value));
  };

  const clearPopoverCloseTimer = () => {
    if (closePopoverTimerRef.current !== null) {
      window.clearTimeout(closePopoverTimerRef.current);
      closePopoverTimerRef.current = null;
    }
  };

  const openPopover = (popover: 'volume' | 'subtitle') => {
    clearPopoverCloseTimer();
    setActivePopover(popover);
  };

  const schedulePopoverClose = () => {
    clearPopoverCloseTimer();
    closePopoverTimerRef.current = window.setTimeout(() => {
      setActivePopover(null);
    }, 120);
  };

  const handlePopoverBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    const nextFocused = e.relatedTarget as Node | null;
    if (!nextFocused || !e.currentTarget.contains(nextFocused)) {
      schedulePopoverClose();
    }
  };

  if (!audioUrl) return null;

  return (
    <div className="bg-white/5 backdrop-blur-md border border-white/10 rounded-2xl p-4 md:p-6 shadow-2xl w-full max-w-3xl mx-auto flex flex-col gap-4">
      <audio
        ref={audioRef}
        src={audioUrl}
        onTimeUpdate={handleTimeUpdate}
        onLoadedMetadata={handleLoadedMetadata}
        onEnded={() => setIsPlaying(false)}
      />
      
      <div className="flex items-center gap-4">
        <button
          onClick={() => setIsPlaying(!isPlaying)}
          className="w-12 h-12 flex items-center justify-center rounded-full bg-indigo-500 hover:bg-indigo-600 text-white transition-colors flex-shrink-0"
        >
          {isPlaying ? <Pause className="w-6 h-6" /> : <Play className="w-6 h-6 ml-1" />}
        </button>

        <div className="flex-1 flex flex-col gap-1">
          <input
            type="range"
            min={0}
            max={duration || 100}
            value={currentTime}
            onChange={handleSeek}
            className="w-full h-2 bg-white/20 rounded-lg appearance-none cursor-pointer accent-indigo-500"
          />
          <div className="flex justify-between text-xs text-white/60 font-mono">
            <span>{formatTime(currentTime)}</span>
            <span>{formatTime(duration)}</span>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={handleCyclePlaybackRate}
            className="px-2 py-1 text-sm font-semibold text-white/75 hover:text-white transition-colors tracking-wide"
            title={t("playerSpeedSwitchTitle")}
          >
            {t("playerSpeedLabel", { rate: playbackRate })}
          </button>

          <div
            className="relative"
            onMouseEnter={() => openPopover('volume')}
            onMouseLeave={schedulePopoverClose}
            onFocusCapture={() => openPopover('volume')}
            onBlurCapture={handlePopoverBlur}
          >
            <button
              onClick={() => setIsMuted(!isMuted)}
              className="text-white/75 hover:text-white transition-colors p-1"
              title={isMuted || volume === 0 ? t("playerUnmute") : t("playerMute")}
            >
              {isMuted || volume === 0 ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
            </button>

            <div
              className={`absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-2.5 py-3 rounded-xl bg-slate-900/95 border border-white/10 backdrop-blur-xl shadow-[0_10px_30px_rgba(0,0,0,0.45)] transition-all duration-150 z-30 ${
                activePopover === 'volume'
                  ? 'opacity-100 pointer-events-auto translate-y-0'
                  : 'opacity-0 pointer-events-none translate-y-1'
              }`}
            >
              <div className="h-28 w-10 flex items-center justify-center">
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={isMuted ? 0 : volume}
                  onChange={handleVolumeChange}
                  className="w-24 h-1.5 bg-white/20 rounded-lg appearance-none cursor-pointer accent-rose-500 -rotate-90 origin-center"
                  aria-label={t("playerVolumeAria")}
                />
              </div>
              <div className="text-sm font-semibold text-white/70 tabular-nums text-center leading-none">
                {Math.round((isMuted ? 0 : volume) * 100)}%
              </div>
              <div className="absolute left-1/2 top-full h-3 w-3 -translate-x-1/2 -translate-y-1/2 rotate-45 bg-slate-900/95 border-r border-b border-white/10" />
            </div>
          </div>

          <div
            className="relative"
            onMouseEnter={() => openPopover('subtitle')}
            onMouseLeave={schedulePopoverClose}
            onFocusCapture={() => openPopover('subtitle')}
            onBlurCapture={handlePopoverBlur}
          >
            <button
              className="px-2 py-1 text-sm font-semibold text-white/75 hover:text-white transition-colors tracking-wide flex items-center gap-1"
              title={t("playerAdjustSubtitleSizeTitle")}
            >
              <Type className="w-4 h-4" />
              {t("playerSubtitleScaleLabel", { scale: Math.round(subtitleFontScale * 100) })}
            </button>

            <div
              className={`absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-2.5 py-3 rounded-xl bg-slate-900/95 border border-white/10 backdrop-blur-xl shadow-[0_10px_30px_rgba(0,0,0,0.45)] transition-all duration-150 z-30 ${
                activePopover === 'subtitle'
                  ? 'opacity-100 pointer-events-auto translate-y-0'
                  : 'opacity-0 pointer-events-none translate-y-1'
              }`}
            >
              <div className="h-28 w-10 flex items-center justify-center">
                <input
                  type="range"
                  min={MIN_SUBTITLE_SCALE}
                  max={MAX_SUBTITLE_SCALE}
                  step={SUBTITLE_SCALE_STEP}
                  value={subtitleFontScale}
                  onChange={handleSubtitleScaleSliderChange}
                  className="w-24 h-1.5 bg-white/20 rounded-lg appearance-none cursor-pointer accent-indigo-500 -rotate-90 origin-center"
                  aria-label={t("playerSubtitleSizeAria")}
                />
              </div>
              <div className="text-sm font-semibold text-white/70 tabular-nums text-center leading-none">
                {Math.round(subtitleFontScale * 100)}%
              </div>
              <div className="absolute left-1/2 top-full h-3 w-3 -translate-x-1/2 -translate-y-1/2 rotate-45 bg-slate-900/95 border-r border-b border-white/10" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
