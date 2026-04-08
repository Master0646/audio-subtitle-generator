import React, { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { Check, X } from "lucide-react";
import { useI18n } from "../lib/i18n";

export interface Subtitle {
  start: number;
  end: number;
  text: string;
}

export interface GenerationLogEntry {
  id: string;
  timestamp: number;
  message: string;
  progress: number;
}

interface SubtitleDisplayProps {
  subtitles: Subtitle[];
  currentTime: number;
  onSeek?: (time: number) => void;
  onUpdateSubtitle?: (index: number, newText: string) => void;
  subtitleFontScale?: number;
  isGenerating?: boolean;
  generationProgress?: number;
  generationStatusMessage?: string | null;
  generationJobId?: string | null;
  generationLogs?: GenerationLogEntry[];
  audioInfo?: {
    name: string;
    size: number;
    duration: number;
    subtitleCount?: number;
  };
}

export function SubtitleDisplay({
  subtitles,
  currentTime,
  onSeek,
  onUpdateSubtitle,
  subtitleFontScale = 1,
  isGenerating = false,
  generationProgress = 0,
  generationStatusMessage = null,
  generationJobId = null,
  generationLogs = [],
  audioInfo,
}: SubtitleDisplayProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const editInputRef = useRef<HTMLTextAreaElement>(null);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const edgeSpacerClassName = "h-[42%] min-h-[120px] pointer-events-none";
  const clampedScale = Math.max(0.7, Math.min(1.6, subtitleFontScale));
  const subtitleTextLayoutStyle: React.CSSProperties = {
    overflowWrap: "anywhere",
    wordBreak: "break-word",
    lineHeight: 1.45,
  };
  const subtitleFontStyles = {
    active: {
      fontSize: `clamp(${1.05 * clampedScale}rem, ${0.95 * clampedScale}rem + 0.8vw, ${1.35 * clampedScale}rem)`,
    },
    inactive: {
      fontSize: `clamp(${0.92 * clampedScale}rem, ${0.82 * clampedScale}rem + 0.45vw, ${1.15 * clampedScale}rem)`,
    },
    editing: {
      fontSize: `clamp(${1.0 * clampedScale}rem, ${0.9 * clampedScale}rem + 0.55vw, ${1.3 * clampedScale}rem)`,
    },
  };
  const formatTime = (time: number) => {
    if (!Number.isFinite(time) || time < 0) {
      return "0:00";
    }
    const minutes = Math.floor(time / 60);
    const seconds = Math.floor(time % 60);
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
  };
  const formatFileSize = (bytes: number) => {
    if (!Number.isFinite(bytes) || bytes <= 0) {
      return "0 B";
    }
    const units = ["B", "KB", "MB", "GB", "TB"];
    let size = bytes;
    let unitIndex = 0;
    while (size >= 1024 && unitIndex < units.length - 1) {
      size /= 1024;
      unitIndex += 1;
    }
    const decimals = size >= 10 || unitIndex === 0 ? 0 : 1;
    return `${size.toFixed(decimals)} ${units[unitIndex]}`;
  };
  const formatLogTime = (timestamp: number) => {
    if (!Number.isFinite(timestamp)) {
      return "--:--:--";
    }
    const date = new Date(timestamp);
    return date.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  };

  const activeIndex = subtitles.findIndex((sub) => currentTime >= sub.start && currentTime <= sub.end);

  useEffect(() => {
    if (activeIndex === -1 || editingIndex !== null || !containerRef.current) {
      return;
    }

    const container = containerRef.current;
    const activeElement = container.querySelector<HTMLElement>(`[data-subtitle-index="${activeIndex}"]`);
    if (!activeElement) {
      return;
    }

    const centeredTop = activeElement.offsetTop - container.clientHeight / 2 + activeElement.clientHeight / 2;
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const nextScrollTop = Math.max(0, Math.min(centeredTop, maxScrollTop));

    container.scrollTo({
      top: nextScrollTop,
      behavior: "smooth",
    });
  }, [activeIndex, editingIndex, subtitles.length]);

  useEffect(() => {
    if (editingIndex !== null && editInputRef.current) {
      editInputRef.current.focus();
      const len = editInputRef.current.value.length;
      editInputRef.current.setSelectionRange(len, len);
    }
  }, [editingIndex]);

  const handleStartEdit = (index: number, text: string) => {
    setEditingIndex(index);
    setEditText(text);
  };

  const handleSaveEdit = () => {
    if (editingIndex !== null && onUpdateSubtitle) {
      onUpdateSubtitle(editingIndex, editText);
    }
    setEditingIndex(null);
  };

  const handleCancelEdit = () => {
    setEditingIndex(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSaveEdit();
      return;
    }
    if (e.key === "Escape") {
      handleCancelEdit();
    }
  };

  if (isGenerating) {
    const safeProgress = Math.max(0, Math.min(100, Math.round(generationProgress)));

    return (
      <div className="flex-1 min-h-0 overflow-hidden p-4 sm:p-6">
        <div className="h-full max-w-4xl mx-auto flex flex-col gap-4">
          <div className="rounded-2xl px-4 py-4 sm:px-5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs uppercase tracking-[0.18em] text-indigo-200/80">
                  {t("subtitleGeneratingTitle")}
                </p>
                <p className="mt-1 text-sm text-indigo-100 break-words">
                  {generationStatusMessage ?? t("statusProcessingAudio")}
                </p>
              </div>
              <span className="text-lg font-semibold text-indigo-100 tabular-nums">{safeProgress}%</span>
            </div>
            <div className="mt-3 h-2 w-full rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-indigo-400 transition-all duration-500"
                style={{ width: `${Math.max(2, safeProgress)}%` }}
              />
            </div>
            {generationJobId ? (
              <p className="mt-2 text-[11px] text-indigo-200/70 truncate">
                {t("jobLabel")}: {generationJobId}
              </p>
            ) : null}
          </div>

          <div className="flex-1 min-h-0 rounded-2xl overflow-hidden flex flex-col">
            <div className="px-4 py-3 border-b border-white/10">
              <p className="text-sm font-medium text-white/90">{t("subtitleGenerationLogsTitle")}</p>
              <p className="text-xs text-white/45 mt-1">{t("subtitleGenerationLogsHint")}</p>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-2 scrollbar-hide">
              {generationLogs.length === 0 ? (
                <p className="text-sm text-white/40 italic">{t("subtitleGenerationLogsEmpty")}</p>
              ) : (
                generationLogs.map((log) => (
                  <div key={log.id} className="rounded-lg px-3 py-2">
                    <div className="flex items-center justify-between gap-3 text-[11px] text-white/50">
                      <span className="tabular-nums">{formatLogTime(log.timestamp)}</span>
                      <span className="tabular-nums">{Math.max(0, Math.min(100, Math.round(log.progress)))}%</span>
                    </div>
                    <p className="mt-1 text-sm text-white/85 break-words">{log.message}</p>
                  </div>
                ))
              )}
            </div>
          </div>

        </div>
      </div>
    );
  }

  if (subtitles.length === 0) {

    return (
      <div className="flex-1 flex items-center justify-center text-white/40 italic">
        {t("subtitleEmptyHint")}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="flex-1 overflow-y-auto px-4 py-8 space-y-6 scrollbar-hide relative mask-image-fade"
      style={{
        maskImage: "linear-gradient(to bottom, transparent, black 10%, black 90%, transparent)",
        WebkitMaskImage: "-webkit-linear-gradient(top, transparent, black 10%, black 90%, transparent)",
      }}
    >
      <div className={`${edgeSpacerClassName} flex items-end justify-center pb-5`}>
        {audioInfo ? (
          <div className="w-full max-w-3xl rounded-xl px-4 py-3 backdrop-blur-sm">
            <p className="truncate text-center text-sm font-medium text-white/85" title={audioInfo.name}>
              {audioInfo.name}
            </p>
            <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-white/55">
              <span>{formatFileSize(audioInfo.size)}</span>
              <span className="text-white/30">•</span>
              <span>
                {formatTime(currentTime)} / {audioInfo.duration > 0 ? formatTime(audioInfo.duration) : "--:--"}
              </span>
              <span className="text-white/30">•</span>
              <span>{t("lineCountWithCount", { count: audioInfo.subtitleCount ?? subtitles.length })}</span>
            </div>
          </div>
        ) : null}
      </div>

      {subtitles.map((sub, index) => {
        const isActive = index === activeIndex;
        const isPast = index < activeIndex;
        const isEditing = editingIndex === index;

        return (
          <motion.div
            key={index}
            data-subtitle-index={index}
            initial={{ opacity: 0, y: 10 }}
            animate={{
              opacity: isEditing || isActive ? 1 : isPast ? 0.32 : 0.18,
              scale: isEditing || isActive ? 1.015 : 1,
              y: 0,
            }}
            transition={{ duration: 0.3 }}
            className={`relative text-center transition-all duration-300 group px-2 sm:px-4 ${isEditing ? "z-20" : ""}`}
          >
            {isEditing ? (
              <div className="max-w-4xl mx-auto w-full flex flex-col items-center gap-2">
                <textarea
                  ref={editInputRef}
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                  onKeyDown={handleKeyDown}
                  className="w-full bg-white/10 border border-white/20 rounded-xl p-4 text-white text-center focus:outline-none focus:border-indigo-500/50 resize-none min-h-[100px] leading-relaxed"
                  style={{ ...subtitleFontStyles.editing, ...subtitleTextLayoutStyle }}
                />
                <div className="flex gap-2">
                  <button
                    onClick={handleSaveEdit}
                    className="p-2 bg-green-500/20 hover:bg-green-500/40 text-green-400 rounded-lg transition-colors"
                    title={t("subtitleSaveTitle")}
                  >
                    <Check className="w-5 h-5" />
                  </button>
                  <button
                    onClick={handleCancelEdit}
                    className="p-2 bg-red-500/20 hover:bg-red-500/40 text-red-400 rounded-lg transition-colors"
                    title={t("subtitleCancelTitle")}
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>
            ) : (
              <div
                onClick={() => {
                  if (isActive) {
                    handleStartEdit(index, sub.text);
                  } else {
                    onSeek?.(sub.start);
                  }
                }}
                className={`mx-auto w-full max-w-4xl px-3 sm:px-4 cursor-pointer hover:opacity-80 transition-all ${
                  isActive
                    ? "font-semibold text-white drop-shadow-[0_0_10px_rgba(255,255,255,0.28)]"
                    : "font-medium text-white/58"
                }`}
                style={{
                  ...(isActive ? subtitleFontStyles.active : subtitleFontStyles.inactive),
                  ...subtitleTextLayoutStyle,
                }}
              >
                {sub.text}
                {isActive && (
                  <div className="text-[10px] uppercase tracking-widest text-white/30 mt-2 opacity-0 group-hover:opacity-100 transition-opacity">
                    {t("subtitleClickToEdit")}
                  </div>
                )}
              </div>
            )}
          </motion.div>
        );
      })}

      <div aria-hidden="true" className={edgeSpacerClassName} />
    </div>
  );
}
