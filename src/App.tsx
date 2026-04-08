import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  Upload,
  FileAudio,
  Loader2,
  AlertCircle,
  Languages,
  Plus,
  Trash2,
  Clock,
  Settings2,
  Maximize2,
  Minimize2,
  History,
  Ban,
  RotateCcw,
  X,
} from "lucide-react";
import { AudioPlayer } from "./components/AudioPlayer";
import { GenerationLogEntry, SubtitleDisplay, Subtitle } from "./components/SubtitleDisplay";
import { SystemSettingsPanel } from "./components/SystemSettingsPanel";
import {
  saveRecord,
  updateRecordSubtitles,
  getAllRecords,
  getRecord,
  deleteRecord,
  createBackupSnapshot,
  listBackupSnapshots,
  restoreBackupById,
  listSubtitleVersions,
  restoreSubtitleVersion,
  cancelTranscriptionJob,
  getActiveRecordTranscriptionJob,
  BackupSnapshot,
  AudioRecord,
  SubtitleVersionSummary,
} from "./lib/storage";
import { AppLanguage, useI18n } from "./lib/i18n";

type TranscriptionJobResponse = {
  id?: string;
  jobId?: string;
  status?: "queued" | "processing" | "completed" | "failed" | "cancelled";
  progress?: number;
  message?: string;
  logs?: Array<{
    id?: string;
    timestamp?: number;
    message?: string;
    progress?: number;
  }>;
  error?: string;
  result?: Subtitle[];
  cancelRequested?: boolean;
};

type ActiveAudioMeta = {
  name: string;
  size: number;
  type: string;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ACTIVE_JOB_STORAGE_KEY = "audio-subtitle-generator:active-job";

type PersistedJobContext = {
  recordId: string;
  jobId: string;
  savedAt: number;
};

type RecordGenerationState = {
  jobId: string | null;
  progress: number;
  statusMessage: string | null;
  logs: GenerationLogEntry[];
  isGenerating: boolean;
  isCancelling: boolean;
};

type ConfirmDialogState = {
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  intent?: "primary" | "danger";
};

const isTypingField = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable;
};

export default function App() {
  const { language, setLanguage, t } = useI18n();
  const appContainerRef = useRef<HTMLDivElement>(null);
  const pollingJobIdsRef = useRef(new Set<string>());
  const [records, setRecords] = useState<AudioRecord[]>([]);
  const [activeRecordId, setActiveRecordId] = useState<string | null>(null);
  const activeRecordIdRef = useRef<string | null>(null);

  useEffect(() => {
    activeRecordIdRef.current = activeRecordId;
  }, [activeRecordId]);

  const [audioMeta, setAudioMeta] = useState<ActiveAudioMeta | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [subtitles, setSubtitles] = useState<Subtitle[]>([]);

  const [currentTime, setCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [seekTime, setSeekTime] = useState<number | null>(null);
  const [recordGenerationStates, setRecordGenerationStates] = useState<Record<string, RecordGenerationState>>({});
  const recordGenerationStatesRef = useRef<Record<string, RecordGenerationState>>({});
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [isRestoringBackup, setIsRestoringBackup] = useState(false);
  const [isBackupManagerOpen, setIsBackupManagerOpen] = useState(false);
  const [backupSnapshots, setBackupSnapshots] = useState<BackupSnapshot[]>([]);
  const [selectedBackupId, setSelectedBackupId] = useState<string | null>(null);
  const [isLoadingBackups, setIsLoadingBackups] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [subtitleFontScale, setSubtitleFontScale] = useState(1);
  const [isImmersiveMode, setIsImmersiveMode] = useState(false);
  const [isVersionPanelOpen, setIsVersionPanelOpen] = useState(false);
  const [subtitleVersions, setSubtitleVersions] = useState<SubtitleVersionSummary[]>([]);
  const [isLoadingVersions, setIsLoadingVersions] = useState(false);
  const [isRestoringVersion, setIsRestoringVersion] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const confirmResolverRef = useRef<((confirmed: boolean) => void) | null>(null);
  const activeRecordGenerationState = activeRecordId ? recordGenerationStates[activeRecordId] : undefined;
  const progress = activeRecordGenerationState?.progress ?? 0;
  const statusMessage = activeRecordGenerationState?.statusMessage ?? null;
  const activeJobId = activeRecordGenerationState?.jobId ?? null;
  const generationLogs = activeRecordGenerationState?.logs ?? [];
  const isActiveRecordGenerating = Boolean(activeRecordGenerationState?.isGenerating);
  const isCancellingJob = Boolean(activeRecordGenerationState?.isCancelling);
  const isAnyRecordGenerating = Object.keys(recordGenerationStates).some(
    (recordId) => recordGenerationStates[recordId]?.isGenerating
  );

  useEffect(() => {
    recordGenerationStatesRef.current = recordGenerationStates;
  }, [recordGenerationStates]);

  useEffect(() => {
    return () => {
      if (confirmResolverRef.current) {
        confirmResolverRef.current(false);
        confirmResolverRef.current = null;
      }
    };
  }, []);

  const localizeJobMessage = useCallback(
    (message: string) => {
      const text = message.trim();
      if (!text) return message;

      if (text === "Job queued.") return t("statusJobQueued");
      if (text === "Uploading audio to Gemini...") return t("statusUploadingToGemini");
      if (text === "Generating subtitles with Gemini...") return t("statusGeneratingWithGemini");
      if (text === "Uploading audio to OpenAI-compatible API...") return t("statusUploadingToOpenAiCompat");
      if (text === "Generating subtitles with OpenAI-compatible API...")
        return t("statusGeneratingWithOpenAiCompat");
      if (text === "Running LLM post-correction...") return t("statusRunningPostCorrection");
      if (text === "Transcribing audio...") return t("statusTranscribingAudio");
      if (text === "Local transcription completed.") return t("statusLocalTranscriptionCompleted");
      if (text === "Job started...") return t("statusJobStartedGeneric");
      if (text === "Resuming interrupted job...") return t("statusResumingInterruptedJob");
      if (text === "Recovered interrupted job. Resuming...") return t("statusRecoveredInterruptedJob");
      if (text === "Audio prepared. Starting transcription...") return t("statusAudioPrepared");
      if (text === "Resuming from prepared audio...") return t("statusResumingPreparedAudio");
      if (text === "Resuming from saved transcription checkpoint...")
        return t("statusResumingTranscriptionCheckpoint");
      if (text === "Local engine unavailable, falling back to Gemini...") return t("statusFallbackToGemini");
      if (text === "Local engine unavailable, falling back to OpenAI-compatible API...")
        return t("statusFallbackToOpenAiCompat");
      if (text === "Transcription failed.") return t("statusTranscriptionFailed");
      if (text === "Cancellation requested...") return t("statusCancellationRequested");
      if (text === "Transcription cancelled.") return t("statusTranscriptionCancelled");

      const mergeMatch = /^Merging audio chunks \((\d+)\/(\d+)\)\.\.\.$/.exec(text);
      if (mergeMatch) {
        return t("statusMergingAudioChunks", { current: mergeMatch[1], total: mergeMatch[2] });
      }

      const geminiDoneMatch = /^Gemini transcription completed with (.+)\.$/.exec(text);
      if (geminiDoneMatch) {
        return t("statusGeminiCompletedModel", { model: geminiDoneMatch[1] });
      }

      const openAiCompatDoneMatch = /^OpenAI-compatible transcription completed with (.+)\.$/.exec(text);
      if (openAiCompatDoneMatch) {
        return t("statusOpenAiCompatCompletedModel", { model: openAiCompatDoneMatch[1] });
      }

      const postCorrectionMatch = /^Post-correcting subtitles \((\d+)\/(\d+)\)\.\.\.$/.exec(text);
      if (postCorrectionMatch) {
        return t("statusPostCorrecting", { offset: postCorrectionMatch[1], total: postCorrectionMatch[2] });
      }

      const resumingPostCorrectionMatch = /^Resuming post-correction from (\d+)\/(\d+)\.\.\.$/.exec(text);
      if (resumingPostCorrectionMatch) {
        return t("statusResumingPostCorrecting", {
          offset: resumingPostCorrectionMatch[1],
          total: resumingPostCorrectionMatch[2],
        });
      }

      const localStartMatch = /^Starting local transcription \((.+)\)\.\.\.$/.exec(text);
      if (localStartMatch) {
        return t("statusStartingLocalTranscription", { model: localStartMatch[1] });
      }

      const localProgressMatch = /^Transcribing\.\.\.\s*(\d+)%$/.exec(text);
      if (localProgressMatch) {
        return `${t("statusTranscribingAudio")} ${localProgressMatch[1]}%`;
      }

      const finishedMatch = /^Transcription finished \((\d+) segments\)\.$/.exec(text);
      if (finishedMatch) {
        return t("statusTranscriptionFinishedSegments", { count: finishedMatch[1] });
      }

      return message;
    },
    [t]
  );

  const localizeVersionSource = useCallback(
    (source: SubtitleVersionSummary["source"]) => {
      if (source === "transcription") return t("versionSourceTranscription");
      if (source === "restore") return t("versionSourceRestore");
      return t("versionSourceSnapshot");
    },
    [t]
  );

  const normalizeRemoteGenerationLogs = useCallback(
    (
      rawLogs: Array<{
        id?: string;
        timestamp?: number;
        message?: string;
        progress?: number;
      }> | undefined
    ): GenerationLogEntry[] => {
      if (!Array.isArray(rawLogs) || rawLogs.length === 0) {
        return [];
      }

      const normalized: GenerationLogEntry[] = [];
      for (let i = 0; i < rawLogs.length; i += 1) {
        const item = rawLogs[i];
        if (!item) continue;
        const rawMessage = String(item.message ?? "").trim();
        if (!rawMessage) continue;

        const progressNumber = Number(item.progress ?? 0);
        const progress = Number.isFinite(progressNumber)
          ? Math.max(0, Math.min(100, Math.round(progressNumber)))
          : 0;
        const timestampNumber = Number(item.timestamp ?? 0);
        const timestamp = Number.isFinite(timestampNumber) && timestampNumber > 0 ? timestampNumber : Date.now() + i;
        const id = String(item.id ?? "").trim() || `${timestamp}-${i}`;

        normalized.push({
          id,
          timestamp,
          message: localizeJobMessage(rawMessage),
          progress,
        });
      }

      normalized.sort((a, b) => a.timestamp - b.timestamp);
      return normalized.length <= 120 ? normalized : normalized.slice(normalized.length - 120);
    },
    [localizeJobMessage]
  );

  const appendGenerationLog = useCallback((recordId: string, message: string, nextProgress: number, force = false) => {
    const normalizedMessage = message.trim();
    if (!normalizedMessage) return;

    const normalizedProgress = Math.max(0, Math.min(100, Math.round(nextProgress)));
    const nextEntry: GenerationLogEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: Date.now(),
      message: normalizedMessage,
      progress: normalizedProgress,
    };

    setRecordGenerationStates((prev) => {
      const current = prev[recordId];
      if (!current) return prev;

      const lastEntry = current.logs[current.logs.length - 1];
      if (!force && lastEntry && lastEntry.message === nextEntry.message && lastEntry.progress === nextEntry.progress) {
        return prev;
      }

      const nextLogs = [...current.logs, nextEntry];
      const cappedLogs = nextLogs.length <= 120 ? nextLogs : nextLogs.slice(nextLogs.length - 120);

      return {
        ...prev,
        [recordId]: {
          ...current,
          logs: cappedLogs,
        },
      };
    });
  }, []);

  const upsertRecordGenerationState = useCallback(
    (recordId: string, updater: (current?: RecordGenerationState) => RecordGenerationState) => {
      setRecordGenerationStates((prev) => ({
        ...prev,
        [recordId]: updater(prev[recordId]),
      }));
    },
    []
  );

  const clearRecordGenerationState = useCallback((recordId: string) => {
    setRecordGenerationStates((prev) => {
      if (!(recordId in prev)) return prev;
      const next = { ...prev };
      delete next[recordId];
      return next;
    });
  }, []);

  const getRecordProgress = useCallback((recordId: string): number => {
    return recordGenerationStatesRef.current[recordId]?.progress ?? 0;
  }, []);

  const isRecordGenerating = useCallback((recordId: string): boolean => {
    return Boolean(recordGenerationStatesRef.current[recordId]?.isGenerating);
  }, []);

  const readPersistedJobContexts = useCallback((): PersistedJobContext[] => {
    try {
      const raw = window.localStorage.getItem(ACTIVE_JOB_STORAGE_KEY);
      if (!raw) return [];

      const parsed = JSON.parse(raw) as unknown;
      const candidates = Array.isArray(parsed) ? parsed : [parsed];
      const normalized: PersistedJobContext[] = [];
      const seenJobIds = new Set<string>();

      for (const item of candidates) {
        if (!item || typeof item !== "object") continue;
        const entry = item as Partial<PersistedJobContext>;
        const recordId = String(entry.recordId ?? "").trim();
        const jobId = String(entry.jobId ?? "").trim();
        const savedAt = Number(entry.savedAt ?? 0);
        if (!recordId || !jobId || seenJobIds.has(jobId)) continue;
        seenJobIds.add(jobId);
        normalized.push({
          recordId,
          jobId,
          savedAt: Number.isFinite(savedAt) ? savedAt : Date.now(),
        });
      }

      normalized.sort((a, b) => b.savedAt - a.savedAt);
      return normalized;
    } catch {
      return [];
    }
  }, []);

  const persistJobContext = useCallback((recordId: string, jobId: string) => {
    try {
      const payload: PersistedJobContext = {
        recordId,
        jobId,
        savedAt: Date.now(),
      };
      const merged = [payload, ...readPersistedJobContexts().filter((entry) => entry.recordId !== recordId && entry.jobId !== jobId)]
        .sort((a, b) => b.savedAt - a.savedAt)
        .slice(0, 40);
      window.localStorage.setItem(ACTIVE_JOB_STORAGE_KEY, JSON.stringify(merged));
    } catch {
      // ignore localStorage write failures
    }
  }, [readPersistedJobContexts]);

  const clearPersistedJobContext = useCallback((recordId?: string, jobId?: string) => {
    try {
      if (!recordId && !jobId) {
        window.localStorage.removeItem(ACTIVE_JOB_STORAGE_KEY);
        return;
      }

      const remaining = readPersistedJobContexts().filter((entry) => {
        if (jobId && entry.jobId === jobId) return false;
        if (recordId && entry.recordId === recordId) return false;
        return true;
      });

      if (remaining.length === 0) {
        window.localStorage.removeItem(ACTIVE_JOB_STORAGE_KEY);
      } else {
        window.localStorage.setItem(ACTIVE_JOB_STORAGE_KEY, JSON.stringify(remaining));
      }
    } catch {
      // ignore localStorage write failures
    }
  }, [readPersistedJobContexts]);

  const resolveConfirmDialog = useCallback((confirmed: boolean) => {
    const resolver = confirmResolverRef.current;
    confirmResolverRef.current = null;
    setConfirmDialog(null);
    if (resolver) {
      resolver(confirmed);
    }
  }, []);

  const requestConfirm = useCallback(
    (options: {
      message: string;
      confirmLabel: string;
      cancelLabel?: string;
      intent?: "primary" | "danger";
    }) => {
      return new Promise<boolean>((resolve) => {
        if (confirmResolverRef.current) {
          confirmResolverRef.current(false);
        }
        confirmResolverRef.current = resolve;
        setConfirmDialog({
          message: options.message,
          confirmLabel: options.confirmLabel,
          cancelLabel: options.cancelLabel ?? t("settingsClose"),
          intent: options.intent ?? "primary",
        });
      });
    },
    [t]
  );

  const handleLanguageChange = (nextLanguage: AppLanguage) => {
    setLanguage(nextLanguage);
  };

  useEffect(() => {
    void loadRecords();
  }, []);

  const loadRecords = async (): Promise<AudioRecord[]> => {
    try {
      const loaded = await getAllRecords();
      setRecords(loaded);
      return loaded;
    } catch (err) {
      console.error("Failed to load records:", err);
      setError(t("errorLoadLibrary"));
      return [];
    }
  };


  const clearActive = () => {
    const currentRecordId = activeRecordIdRef.current;
    setAudioMeta(null);
    setAudioUrl(null);
    setSubtitles([]);
    setActiveRecordId(null);
    activeRecordIdRef.current = null;
    setSeekTime(null);
    setCurrentTime(0);
    setAudioDuration(0);
    setError(null);
    setSubtitleVersions([]);
    setIsVersionPanelOpen(false);
    setIsImmersiveMode(false);
    if (currentRecordId) {
      clearPersistedJobContext(currentRecordId);
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
  };

  const enterImmersiveMode = useCallback(async () => {
    if (!audioMeta) return;
    setIsImmersiveMode(true);
    if (document.fullscreenElement === appContainerRef.current) return;
    if (appContainerRef.current) {
      try {
        await appContainerRef.current.requestFullscreen();
      } catch (err) {
        console.warn("Unable to enter fullscreen immersive mode:", err);
      }
    }
  }, [audioMeta]);

  const exitImmersiveMode = useCallback(async () => {
    setIsImmersiveMode(false);
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch (err) {
        console.warn("Unable to exit fullscreen immersive mode:", err);
      }
    }
  }, []);

  const toggleImmersiveMode = useCallback(async () => {
    if (isImmersiveMode) {
      await exitImmersiveMode();
      return;
    }
    await enterImmersiveMode();
  }, [enterImmersiveMode, exitImmersiveMode, isImmersiveMode]);

  useEffect(() => {
    const handleFullscreenChange = () => {
      if (!document.fullscreenElement) {
        setIsImmersiveMode(false);
      }
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  useEffect(() => {
    if (!audioMeta && isImmersiveMode) {
      void exitImmersiveMode();
    }
  }, [audioMeta, isImmersiveMode, exitImmersiveMode]);

  useEffect(() => {
    const handleKeydown = (event: KeyboardEvent) => {
      if (isTypingField(event.target)) return;

      if ((event.key === "f" || event.key === "F") && audioMeta) {
        event.preventDefault();
        void toggleImmersiveMode();
        return;
      }

      if (event.key === "Escape" && isImmersiveMode) {
        event.preventDefault();
        void exitImmersiveMode();
      }
    };

    window.addEventListener("keydown", handleKeydown);
    return () => window.removeEventListener("keydown", handleKeydown);
  }, [audioMeta, isImmersiveMode, toggleImmersiveMode, exitImmersiveMode]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      await processNewFile(file);
      e.target.value = "";
    }
  };

  const processNewFile = async (file: File) => {
    if (!file.type.startsWith("audio/")) {
      setError(t("errorUploadValidAudio"));
      return;
    }

    try {
      const record = await saveRecord(file, []);
      await loadRecords();
      await loadRecordContent(record.id);
    } catch (err) {
      console.error("Failed to save record:", err);
      setError(t("errorSaveAudio"));
    }
  };

  const refreshSubtitleVersions = useCallback(async (recordId: string) => {
    setIsLoadingVersions(true);
    try {
      const versions = await listSubtitleVersions(recordId);
      setSubtitleVersions(versions);
    } catch (err) {
      console.error("Failed to load subtitle versions:", err);
    } finally {
      setIsLoadingVersions(false);
    }
  }, []);

  const loadRecordContent = async (id: string, options?: { tryResumePersistedJob?: boolean }) => {
    try {
      const record = await getRecord(id);
      if (!record) {
        setError(t("errorSelectedAudioNotFound"));
        await loadRecords();
        return;
      }

      setAudioMeta({ name: record.name, size: record.size, type: record.type });
      setAudioUrl(record.audioUrl);
      setSubtitles(record.subtitles || []);
      setActiveRecordId(id);
      activeRecordIdRef.current = id;
      setError(null);
      setCurrentTime(0);
      setAudioDuration(0);
      setSeekTime(null);
      if (!isRecordGenerating(id)) {
        clearRecordGenerationState(id);
      }
      void refreshSubtitleVersions(id);

      if (options?.tryResumePersistedJob) {
        const activeJob = await getActiveRecordTranscriptionJob(id).catch(() => null);
        if (activeJob?.id && (activeJob.status === "queued" || activeJob.status === "processing")) {
          const jobProgress = Math.max(0, Math.min(100, Math.round(Number(activeJob.progress ?? 0))));
          const remoteLogs = normalizeRemoteGenerationLogs(activeJob.logs);
          const hydratedProgress = Math.max(jobProgress, remoteLogs[remoteLogs.length - 1]?.progress ?? 0);
          const reconnectMessage =
            typeof activeJob.message === "string" && activeJob.message.trim()
              ? localizeJobMessage(activeJob.message)
              : t("statusReconnectExistingJob");
          upsertRecordGenerationState(id, (current) => ({
            jobId: activeJob.id!,
            progress: hydratedProgress,
            statusMessage: reconnectMessage,
            logs:
              current?.jobId === activeJob.id && current.logs.length > 0
                ? current.logs
                : remoteLogs,
            isGenerating: true,
            isCancelling: false,
          }));
          appendGenerationLog(id, reconnectMessage, hydratedProgress);
          persistJobContext(id, activeJob.id);
          void connectToTranscriptionJob(id, activeJob.id);
          return;
        }

        const persisted = readPersistedJobContexts().find((entry) => entry.recordId === id);
        if (persisted) {
          const response = await fetch(`/api/transcribe-jobs/${encodeURIComponent(persisted.jobId)}`);
          if (response.status === 404) {
            clearPersistedJobContext(id, persisted.jobId);
            return;
          }
          if (response.ok) {
            const job = (await response.json()) as TranscriptionJobResponse;
            if (job.status === "queued" || job.status === "processing") {
              const jobProgress = Math.max(0, Math.min(100, Math.round(Number(job.progress ?? 0))));
              const remoteLogs = normalizeRemoteGenerationLogs(job.logs);
              const hydratedProgress = Math.max(jobProgress, remoteLogs[remoteLogs.length - 1]?.progress ?? 0);
              const reconnectMessage =
                typeof job.message === "string" && job.message.trim()
                  ? localizeJobMessage(job.message)
                  : t("statusReconnectExistingJob");
              upsertRecordGenerationState(id, (current) => ({
                jobId: persisted.jobId,
                progress: hydratedProgress,
                statusMessage: reconnectMessage,
                logs:
                  current?.jobId === persisted.jobId && current.logs.length > 0
                    ? current.logs
                    : remoteLogs,
                isGenerating: true,
                isCancelling: false,
              }));
              appendGenerationLog(id, reconnectMessage, hydratedProgress);
              void connectToTranscriptionJob(id, persisted.jobId);
            } else {
              clearPersistedJobContext(id, persisted.jobId);
            }
          }
        }
      }
    } catch (err) {
      console.error("Failed to load record:", err);
      setError(t("errorLoadSelectedAudio"));
    }
  };

  const handleDeleteRecord = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (isRecordGenerating(id)) return;

    try {
      await deleteRecord(id);
      await loadRecords();
      clearRecordGenerationState(id);
      clearPersistedJobContext(id);

      if (activeRecordId === id) {
        clearActive();
      }
    } catch (err) {
      console.error("Failed to delete record:", err);
      setError(t("errorDeleteAudioRecord"));
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await processNewFile(file);
    }
  };

  const handleUpdateSubtitle = async (index: number, newText: string) => {
    if (!activeRecordId) return;

    const updatedSubtitles = [...subtitles];
    updatedSubtitles[index] = { ...updatedSubtitles[index], text: newText };

    setSubtitles(updatedSubtitles);
    await updateRecordSubtitles(activeRecordId, updatedSubtitles);
  };

  const openVersionPanel = async () => {
    if (!activeRecordId) return;
    setIsVersionPanelOpen(true);
    await refreshSubtitleVersions(activeRecordId);
  };

  const handleRestoreSubtitleVersion = async (versionId: string) => {
    if (!activeRecordId || isRestoringVersion) return;
    const confirmed = await requestConfirm({
      message: t("confirmRestoreSubtitleVersion"),
      confirmLabel: t("restoreVersion"),
      intent: "danger",
    });
    if (!confirmed) return;

    setIsRestoringVersion(true);
    setError(null);
    try {
      const restored = await restoreSubtitleVersion(activeRecordId, versionId);
      if (!restored) {
        throw new Error(t("errorSubtitleVersionNotFound"));
      }
      await loadRecords();
      await loadRecordContent(activeRecordId);
      await refreshSubtitleVersions(activeRecordId);
      upsertRecordGenerationState(activeRecordId, (current) => ({
        jobId: current?.jobId ?? null,
        progress: current?.progress ?? 0,
        statusMessage: t("statusSubtitleVersionRestored"),
        logs: current?.logs ?? [],
        isGenerating: current?.isGenerating ?? false,
        isCancelling: false,
      }));
    } catch (err: any) {
      console.error("Restore subtitle version failed:", err);
      setError(err.message || t("errorRestoreSubtitleVersion"));
    } finally {
      setIsRestoringVersion(false);
    }
  };

  const openBackupManager = async () => {
    if (isBackingUp || isRestoringBackup) return;
    setIsBackupManagerOpen(true);
    setIsLoadingBackups(true);
    setError(null);
    try {
      const snapshots = await listBackupSnapshots();
      setBackupSnapshots(snapshots);
      setSelectedBackupId((prev) =>
        prev && snapshots.some((snapshot) => snapshot.id === prev) ? prev : (snapshots[0]?.id ?? null)
      );
    } catch (err: any) {
      console.error("Load backups failed:", err);
      setError(err.message || t("errorLoadBackups"));
    } finally {
      setIsLoadingBackups(false);
    }
  };

  const restoreSelectedBackup = async () => {
    if (!selectedBackupId || isRestoringBackup || isBackingUp) return;
    const confirmed = await requestConfirm({
      message: t("confirmRestoreBackup"),
      confirmLabel: t("restoreSelectedBackup"),
      intent: "danger",
    });
    if (!confirmed) return;

    setIsRestoringBackup(true);
    setError(null);
    try {
      const result = await restoreBackupById(selectedBackupId);
      pollingJobIdsRef.current.clear();
      setRecordGenerationStates({});
      recordGenerationStatesRef.current = {};
      clearPersistedJobContext();
      clearActive();
      await loadRecords();
      setIsBackupManagerOpen(false);
      window.alert(
        t("restoreCompletedAlert", {
          backupId: result.backupId,
          restoredRecords: result.restoredRecords,
          restoredAudios: result.restoredAudios,
        })
      );
    } catch (err: any) {
      console.error("Restore backup failed:", err);
      setError(err.message || t("errorRestoreBackup"));
    } finally {
      setIsRestoringBackup(false);
    }
  };

  const cancelCurrentJob = async () => {
    if (!activeRecordId || !activeJobId || isCancellingJob) return;
    const targetRecordId = activeRecordId;
    upsertRecordGenerationState(targetRecordId, (current) => ({
      jobId: current?.jobId ?? activeJobId,
      progress: current?.progress ?? 0,
      statusMessage: current?.statusMessage ?? null,
      logs: current?.logs ?? [],
      isGenerating: current?.isGenerating ?? true,
      isCancelling: true,
    }));
    setError(null);

    try {
      await cancelTranscriptionJob(activeJobId);
      const cancellingMessage = t("statusCancellationRequested");
      upsertRecordGenerationState(targetRecordId, (current) => ({
        jobId: current?.jobId ?? activeJobId,
        progress: current?.progress ?? 0,
        statusMessage: cancellingMessage,
        logs: current?.logs ?? [],
        isGenerating: current?.isGenerating ?? true,
        isCancelling: true,
      }));
      appendGenerationLog(targetRecordId, cancellingMessage, getRecordProgress(targetRecordId), true);
    } catch (err: any) {
      console.error("Cancel transcription failed:", err);
      setError(err.message || t("errorCancelTranscription"));
    } finally {
      upsertRecordGenerationState(targetRecordId, (current) => ({
        jobId: current?.jobId ?? activeJobId,
        progress: current?.progress ?? 0,
        statusMessage: current?.statusMessage ?? null,
        logs: current?.logs ?? [],
        isGenerating: current?.isGenerating ?? false,
        isCancelling: false,
      }));
    }
  };

  const pollJobUntilDone = useCallback(async (recordId: string, jobId: string) => {
    const deadline = Date.now() + 2 * 60 * 60 * 1000;
    let latestProgress = 0;

    while (Date.now() < deadline) {
      const response = await fetch(`/api/transcribe-jobs/${jobId}`);
      if (!response.ok) {
        throw new Error(t("errorQueryJob", { status: response.status }));
      }

      const job: TranscriptionJobResponse = await response.json();

      if (typeof job.progress === "number") {
        latestProgress = Math.max(0, Math.min(100, Math.round(job.progress)));
        upsertRecordGenerationState(recordId, (current) => ({
          jobId: current?.jobId ?? jobId,
          progress: latestProgress,
          statusMessage: current?.statusMessage ?? null,
          logs: current?.logs ?? [],
          isGenerating: true,
          isCancelling: current?.isCancelling ?? false,
        }));
      }

      if (typeof job.message === "string" && job.message.length > 0) {
        const localizedMessage = localizeJobMessage(job.message);
        upsertRecordGenerationState(recordId, (current) => ({
          jobId: current?.jobId ?? jobId,
          progress: latestProgress,
          statusMessage: localizedMessage,
          logs: current?.logs ?? [],
          isGenerating: true,
          isCancelling: current?.isCancelling ?? false,
        }));
        appendGenerationLog(recordId, localizedMessage, latestProgress);
      }

      if (job.status === "completed") {
        return Array.isArray(job.result) ? job.result : [];
      }

      if (job.status === "failed") {
        throw new Error(job.error || t("errorTranscriptionFailed"));
      }

      if (job.status === "cancelled") {
        throw new Error(t("errorTranscriptionCancelled"));
      }

      await sleep(1500);
    }

    throw new Error(t("errorTranscriptionTimeout"));
  }, [appendGenerationLog, localizeJobMessage, t, upsertRecordGenerationState]);

  const connectToTranscriptionJob = useCallback(async (recordId: string, jobId: string) => {
    if (pollingJobIdsRef.current.has(jobId)) {
      return;
    }

    pollingJobIdsRef.current.add(jobId);
    persistJobContext(recordId, jobId);
    upsertRecordGenerationState(recordId, (current) => ({
      jobId,
      progress: current?.progress ?? 0,
      statusMessage: current?.statusMessage ?? null,
      logs: current?.logs ?? [],
      isGenerating: true,
      isCancelling: false,
    }));

    try {
      const parsedSubtitles = await pollJobUntilDone(recordId, jobId);
      await updateRecordSubtitles(recordId, parsedSubtitles);
      await loadRecords();
      await refreshSubtitleVersions(recordId);

      if (activeRecordIdRef.current === recordId) {
        setSubtitles(parsedSubtitles);
      }

      const completedMessage = t("statusCompletedSegments", { count: parsedSubtitles.length });
      upsertRecordGenerationState(recordId, (current) => ({
        jobId: current?.jobId ?? jobId,
        progress: 100,
        statusMessage: completedMessage,
        logs: current?.logs ?? [],
        isGenerating: true,
        isCancelling: false,
      }));
      appendGenerationLog(recordId, completedMessage, 100, true);
    } catch (err: any) {
      console.error("Error generating subtitles:", err);
      const failureMessage = err.message || t("errorGenerateSubtitles");
      const latestProgress = getRecordProgress(recordId);
      upsertRecordGenerationState(recordId, (current) => ({
        jobId: current?.jobId ?? jobId,
        progress: latestProgress,
        statusMessage: failureMessage,
        logs: current?.logs ?? [],
        isGenerating: true,
        isCancelling: false,
      }));
      appendGenerationLog(recordId, failureMessage, latestProgress, true);
      if (activeRecordIdRef.current === recordId) {
        setError(failureMessage);
      }
    } finally {
      pollingJobIdsRef.current.delete(jobId);
      clearPersistedJobContext(recordId, jobId);
      upsertRecordGenerationState(recordId, (current) => {
        const fallback: RecordGenerationState = {
          jobId: null,
          progress: 0,
          statusMessage: null,
          logs: [],
          isGenerating: false,
          isCancelling: false,
        };
        const next = current ?? fallback;
        if (next.jobId && next.jobId !== jobId) {
          return next;
        }
        return {
          ...next,
          jobId: null,
          isGenerating: false,
          isCancelling: false,
        };
      });
    }
  }, [
    appendGenerationLog,
    clearPersistedJobContext,
    getRecordProgress,
    loadRecords,
    persistJobContext,
    pollJobUntilDone,
    refreshSubtitleVersions,
    t,
    upsertRecordGenerationState,
  ]);

  const generateSubtitles = async () => {
    if (!activeRecordId || !audioMeta || isRecordGenerating(activeRecordId)) return;
    if (subtitles.length > 0) {
      const confirmed = await requestConfirm({
        message: t("confirmRegenerateSubtitles"),
        confirmLabel: t("regenerate"),
        intent: "danger",
      });
      if (!confirmed) return;
    }

    const targetRecordId = activeRecordId;
    setError(null);
    const submittingMessage = t("statusSubmittingJob");
    upsertRecordGenerationState(targetRecordId, () => ({
      jobId: null,
      progress: 0,
      statusMessage: submittingMessage,
      logs: [],
      isGenerating: true,
      isCancelling: false,
    }));
    appendGenerationLog(targetRecordId, submittingMessage, 0, true);

    try {
      const response = await fetch(`/api/records/${encodeURIComponent(targetRecordId)}/transcribe`, {
        method: "POST",
      });

      const payload = await response.json().catch(() => ({}));

      if (!response.ok) {
        if (response.status === 409 && payload?.jobId) {
          const reconnectMessage = t("statusReconnectExistingJob");
          upsertRecordGenerationState(targetRecordId, (current) => ({
            jobId: current?.jobId ?? null,
            progress: Math.max(current?.progress ?? 0, 2),
            statusMessage: reconnectMessage,
            logs: current?.logs ?? [],
            isGenerating: true,
            isCancelling: false,
          }));
          appendGenerationLog(targetRecordId, reconnectMessage, 2);
        } else {
          throw new Error(payload?.error || t("errorServerWithStatus", { status: response.status }));
        }
      }

      const jobId = String(payload?.jobId ?? payload?.id ?? "").trim();
      if (!jobId) {
        throw new Error(t("errorNoJobId"));
      }

      if (response.status === 409) {
        const reconnectMessage = t("statusReconnectExistingJob");
        upsertRecordGenerationState(targetRecordId, (current) => ({
          jobId: current?.jobId ?? jobId,
          progress: Math.max(current?.progress ?? 0, 5),
          statusMessage: reconnectMessage,
          logs: current?.logs ?? [],
          isGenerating: true,
          isCancelling: false,
        }));
        appendGenerationLog(targetRecordId, reconnectMessage, 5, true);
      } else {
        const jobStartedMessage = t("statusJobStarted");
        upsertRecordGenerationState(targetRecordId, (current) => ({
          jobId: current?.jobId ?? jobId,
          progress: Math.max(current?.progress ?? 0, 5),
          statusMessage: jobStartedMessage,
          logs: current?.logs ?? [],
          isGenerating: true,
          isCancelling: false,
        }));
        appendGenerationLog(targetRecordId, jobStartedMessage, 5);
      }

      await connectToTranscriptionJob(targetRecordId, jobId);
    } catch (err: any) {
      console.error("Error generating subtitles:", err);
      const failureMessage = err.message || t("errorGenerateSubtitles");
      const latestProgress = getRecordProgress(targetRecordId);
      upsertRecordGenerationState(targetRecordId, (current) => ({
        jobId: null,
        progress: latestProgress,
        statusMessage: failureMessage,
        logs: current?.logs ?? [],
        isGenerating: false,
        isCancelling: false,
      }));
      appendGenerationLog(targetRecordId, failureMessage, latestProgress, true);
      if (activeRecordIdRef.current === targetRecordId) {
        setError(failureMessage);
      }
      clearPersistedJobContext(targetRecordId);
    }
  };

  const createBackupNow = async () => {
    if (isBackingUp || isRestoringBackup) return;

    setIsBackingUp(true);
    setError(null);
    try {
      const snapshot = await createBackupSnapshot();
      window.alert(
        t("backupCreatedAlert", {
          id: snapshot.id,
          recordCount: snapshot.recordCount,
          audioCount: snapshot.audioCount,
        })
      );
    } catch (err: any) {
      console.error("Create backup failed:", err);
      setError(err.message || t("errorCreateBackup"));
    } finally {
      setIsBackingUp(false);
    }
  };

  const exportSubtitlesAsSrt = async () => {
    if (!activeRecordId || subtitles.length === 0 || isExporting) return;

    setIsExporting(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/records/${encodeURIComponent(activeRecordId)}/subtitles/export?format=srt`
      );
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload?.error || t("errorExportWithStatus", { status: response.status }));
      }

      const blob = await response.blob();
      const contentDisposition = response.headers.get("content-disposition") || "";
      const utf8NameMatch = /filename\*=UTF-8''([^;]+)/i.exec(contentDisposition);
      const fallbackNameMatch = /filename=\"?([^\";]+)\"?/i.exec(contentDisposition);
      const rawName = utf8NameMatch?.[1]
        ? decodeURIComponent(utf8NameMatch[1])
        : fallbackNameMatch?.[1] || "subtitles.srt";

      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = rawName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      console.error("Export subtitles failed:", err);
      setError(err.message || t("errorExportSubtitles"));
    } finally {
      setIsExporting(false);
    }
  };

  const subtitleDisplayScale = subtitleFontScale;

  return (
    <div
      ref={appContainerRef}
      className="h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 flex flex-col font-sans overflow-hidden"
    >
      <header
        className={`p-4 border-b border-white/10 bg-black/20 backdrop-blur-md z-10 flex-shrink-0 ${
          isImmersiveMode ? "hidden" : ""
        }`}
      >
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-indigo-500/20 flex items-center justify-center border border-indigo-500/30">
              <FileAudio className="w-5 h-5 text-indigo-400" />
            </div>
            <h1 className="text-lg font-semibold tracking-tight text-white">{t("appTitle")}</h1>
          </div>
          <label className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-white/15 bg-white/[0.03] text-xs text-white/80">
            <Languages className="w-3.5 h-3.5 text-white/60" />
            <span>{t("languageLabel")}</span>
            <select
              value={language}
              onChange={(e) => handleLanguageChange(e.target.value as AppLanguage)}
              className="bg-transparent text-white text-xs outline-none border-0"
            >
              <option value="zh-CN" className="bg-slate-900 text-white">
                {t("languageChinese")}
              </option>
              <option value="en-US" className="bg-slate-900 text-white">
                {t("languageEnglish")}
              </option>
            </select>
          </label>
        </div>
      </header>

      <main
        className={`flex-1 flex w-full min-h-0 ${
          isImmersiveMode ? "p-0 gap-0" : "max-w-7xl mx-auto p-4 gap-6"
        }`}
      >
        <div
          className={`w-80 flex flex-col gap-4 bg-black/20 rounded-2xl border border-white/5 p-4 overflow-hidden ${
            isImmersiveMode ? "hidden" : ""
          }`}
        >
          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center justify-center gap-2 w-full py-3 px-4 bg-indigo-500 hover:bg-indigo-600 text-white rounded-xl font-medium transition-colors"
          >
            <Plus className="w-5 h-5" />
            {t("newUpload")}
          </button>
          <input type="file" accept="audio/*" className="hidden" ref={fileInputRef} onChange={handleFileChange} />

          <div className="flex-1 overflow-y-auto space-y-2 pr-2 scrollbar-hide">
            {records.length === 0 ? (
              <div className="text-center text-white/40 text-sm mt-8">{t("emptyLibrary")}</div>
            ) : (
              records.map((record) => (
                <div
                  key={record.id}
                  onClick={() => void loadRecordContent(record.id, { tryResumePersistedJob: true })}
                  className={`p-3 rounded-xl border cursor-pointer transition-all group ${
                    activeRecordId === record.id
                      ? "bg-indigo-500/20 border-indigo-500/50"
                      : "bg-white/5 border-white/10 hover:bg-white/10"
                  }`}
                >
                  <div className="flex justify-between items-start mb-1">
                    <p className="text-sm font-medium text-white truncate pr-2" title={record.name}>
                      {record.name}
                    </p>
                    <button
                      onClick={(e) => void handleDeleteRecord(e, record.id)}
                      className="text-white/30 hover:text-red-400 opacity-0 group-hover:opacity-100 transition-opacity disabled:opacity-20"
                      disabled={isRecordGenerating(record.id)}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="flex items-center justify-between text-xs text-white/50">
                    <span className="flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {new Date(record.createdAt).toLocaleDateString(language)}
                    </span>
                    <span>
                      {record.subtitles?.length > 0
                        ? t("lineCountWithCount", { count: record.subtitles.length })
                        : t("noSubtitles")}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="grid grid-cols-3 gap-2">
            <button
              onClick={createBackupNow}
              disabled={isBackingUp || isRestoringBackup}
              className="py-2 px-3 text-xs rounded-lg border border-white/15 text-white/80 hover:bg-white/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {isBackingUp ? t("backingUp") : t("backup")}
            </button>
            <button
              onClick={() => void openBackupManager()}
              disabled={isBackingUp || isRestoringBackup}
              className="py-2 px-3 text-xs rounded-lg border border-amber-400/30 text-amber-200 hover:bg-amber-400/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {isRestoringBackup ? t("restoring") : t("restoreBackup")}
            </button>
            <button
              onClick={() => setIsSettingsOpen(true)}
              disabled={isBackingUp || isRestoringBackup || isAnyRecordGenerating}
              className="py-2 px-3 text-xs rounded-lg border border-indigo-400/30 text-indigo-200 hover:bg-indigo-400/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-1"
            >
              <Settings2 className="w-3.5 h-3.5" />
              {t("settings")}
            </button>
          </div>
        </div>

        <div
          className={`flex-1 flex flex-col min-w-0 bg-black/20 overflow-hidden relative ${
            isImmersiveMode ? "rounded-none border-0" : "rounded-2xl border border-white/5"
          }`}
        >
          {!audioMeta ? (
            <div
              className={`flex-1 flex flex-col items-center justify-center p-8 text-center transition-colors ${
                isDragging ? "bg-indigo-500/10" : ""
              }`}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
            >
              <div className="w-16 h-16 rounded-full bg-white/5 flex items-center justify-center mb-4">
                <Upload className="w-8 h-8 text-white/40" />
              </div>
              <h3 className="text-xl font-medium text-white mb-2">{t("selectAudioTitle")}</h3>
              <p className="text-white/50 text-sm max-w-sm">
                {t("selectAudioDesc")}
              </p>
            </div>
          ) : (
            <div className={`flex-1 flex flex-col min-h-0 ${isImmersiveMode ? "p-0 gap-0" : "p-4 gap-4"}`}>
              {isImmersiveMode ? (
                <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 bg-black/35 backdrop-blur-md flex-shrink-0">
                  <div className="flex items-center gap-3 truncate">
                    <div className="w-8 h-8 rounded-lg bg-indigo-500/20 flex items-center justify-center flex-shrink-0">
                      <FileAudio className="w-4 h-4 text-indigo-400" />
                    </div>
                    <div className="truncate">
                      <p className="text-sm font-medium text-white truncate">{audioMeta.name}</p>
                      <p className="text-xs text-white/50">{t("immersiveHint")}</p>
                    </div>
                  </div>
                  <button
                    onClick={() => void toggleImmersiveMode()}
                    className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-white/20 hover:bg-white/10 text-white text-sm transition-colors"
                  >
                    <Minimize2 className="w-4 h-4" />
                    {t("immersiveExit")}
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between bg-white/5 border border-white/10 rounded-xl p-3 flex-shrink-0">
                  <div className="flex items-center gap-3 truncate">
                    <div className="w-8 h-8 rounded-lg bg-indigo-500/20 flex items-center justify-center flex-shrink-0">
                      <FileAudio className="w-4 h-4 text-indigo-400" />
                    </div>
                    <div className="truncate">
                      <p className="text-sm font-medium text-white truncate">{audioMeta.name}</p>
                      <p className="text-xs text-white/50">{(audioMeta.size / (1024 * 1024)).toFixed(2)} MB</p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => void toggleImmersiveMode()}
                      className="flex items-center justify-center gap-2 px-3 py-1.5 rounded-lg border border-indigo-300/30 hover:bg-indigo-400/10 text-indigo-100 text-sm font-medium transition-colors"
                      title={t("immersiveToggleTitle")}
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                      {t("immersiveButton")}
                    </button>

                    <button
                      onClick={exportSubtitlesAsSrt}
                      disabled={subtitles.length === 0 || isExporting || isActiveRecordGenerating}
                      className="flex items-center justify-center gap-2 px-4 py-1.5 rounded-lg border border-white/20 hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-medium transition-colors"
                    >
                      {isExporting ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          {t("exporting")}
                        </>
                      ) : (
                        t("exportSrt")
                      )}
                    </button>

                    <button
                      onClick={() => void openVersionPanel()}
                      disabled={!activeRecordId || isActiveRecordGenerating}
                      className="flex items-center justify-center gap-2 px-4 py-1.5 rounded-lg border border-cyan-300/30 hover:bg-cyan-400/10 disabled:opacity-40 disabled:cursor-not-allowed text-cyan-100 text-sm font-medium transition-colors"
                    >
                      <History className="w-3.5 h-3.5" />
                      {t("subtitleVersions")}
                    </button>

                    <button
                      onClick={generateSubtitles}
                      disabled={isActiveRecordGenerating}
                      className="flex items-center justify-center gap-2 px-4 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-600 disabled:bg-indigo-500/50 disabled:cursor-not-allowed text-white text-sm font-medium transition-colors"
                    >
                      {isActiveRecordGenerating ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          {t("generatingProgress", { progress })}
                        </>
                      ) : subtitles.length > 0 ? (
                        t("regenerate")
                      ) : (
                        t("generate")
                      )}
                    </button>

                    {isActiveRecordGenerating && activeJobId ? (
                      <button
                        onClick={() => void cancelCurrentJob()}
                        disabled={isCancellingJob}
                        className="flex items-center justify-center gap-2 px-4 py-1.5 rounded-lg border border-rose-300/35 hover:bg-rose-500/12 disabled:opacity-50 disabled:cursor-not-allowed text-rose-100 text-sm font-medium transition-colors"
                      >
                        {isCancellingJob ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            {t("cancelling")}
                          </>
                        ) : (
                          <>
                            <Ban className="w-3.5 h-3.5" />
                            {t("cancelJob")}
                          </>
                        )}
                      </button>
                    ) : null}
                  </div>
                </div>
              )}

              {error && (
                <div
                  className={`bg-red-500/10 border border-red-500/20 p-3 flex items-start gap-2 text-red-400 flex-shrink-0 ${
                    isImmersiveMode ? "mx-4 mt-3 rounded-lg" : "rounded-xl"
                  }`}
                >
                  <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                  <p className="text-sm">{error}</p>
                </div>
              )}

              <div
                className={`flex-1 min-h-0 overflow-hidden flex flex-col ${
                  isImmersiveMode ? "bg-black/70 mt-3" : "bg-black/40 rounded-xl border border-white/5"
                }`}
              >
                <SubtitleDisplay
                  subtitles={subtitles}
                  currentTime={currentTime}
                  onSeek={(time) => setSeekTime(time + Math.random() * 0.0001)}
                  onUpdateSubtitle={(index, text) => void handleUpdateSubtitle(index, text)}
                  subtitleFontScale={subtitleDisplayScale}
                  isGenerating={isActiveRecordGenerating}
                  generationProgress={progress}
                  generationStatusMessage={statusMessage}
                  generationJobId={activeJobId}
                  generationLogs={generationLogs}
                  audioInfo={
                    audioMeta
                      ? {
                          name: audioMeta.name,
                          size: audioMeta.size,
                          duration: audioDuration,
                          subtitleCount: subtitles.length,
                        }
                      : undefined
                  }
                />
              </div>

              <div
                className={`flex-shrink-0 ${isImmersiveMode ? "px-4 py-3 border-t border-white/10 bg-black/35" : "pt-2"}`}
              >
                <AudioPlayer
                  audioUrl={audioUrl}
                  onTimeUpdate={setCurrentTime}
                  onDurationChange={setAudioDuration}
                  seekTime={seekTime}
                  subtitleFontScale={subtitleFontScale}
                  onSubtitleFontScaleChange={setSubtitleFontScale}
                />
              </div>
            </div>
          )}
        </div>
      </main>
      {confirmDialog && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => resolveConfirmDialog(false)}
        >
          <div
            className="w-full max-w-lg rounded-2xl border border-white/15 bg-slate-950/95 p-5"
            onClick={(event) => event.stopPropagation()}
          >
            <p className="text-sm text-white/85 leading-6">{confirmDialog.message}</p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                onClick={() => resolveConfirmDialog(false)}
                className="px-3 py-2 rounded-lg border border-white/15 text-sm text-white/75 hover:bg-white/10 transition-colors"
              >
                {confirmDialog.cancelLabel}
              </button>
              <button
                onClick={() => resolveConfirmDialog(true)}
                className={`px-4 py-2 rounded-lg text-sm font-medium text-white transition-colors ${
                  confirmDialog.intent === "danger"
                    ? "bg-rose-500 hover:bg-rose-600"
                    : "bg-indigo-500 hover:bg-indigo-600"
                }`}
              >
                {confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
      {isVersionPanelOpen && (
        <div className="fixed inset-0 z-40 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-3xl max-h-[80vh] overflow-hidden rounded-2xl border border-white/15 bg-slate-950/95 flex flex-col">
            <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">{t("subtitleVersionsTitle")}</h3>
              <button
                onClick={() => setIsVersionPanelOpen(false)}
                className="w-8 h-8 rounded-lg border border-white/15 text-white/70 hover:text-white hover:bg-white/10 transition-colors flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
              {isLoadingVersions ? (
                <div className="text-sm text-white/70 flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {t("loadingSubtitleVersions")}
                </div>
              ) : subtitleVersions.length === 0 ? (
                <div className="text-sm text-white/50">{t("emptySubtitleVersions")}</div>
              ) : (
                subtitleVersions.map((version) => (
                  <div
                    key={version.id}
                    className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm text-white font-medium truncate">
                        {localizeVersionSource(version.source)} · {version.segmentCount} {t("lineCountUnit")}
                      </p>
                      <p className="text-xs text-white/55">
                        {new Date(version.createdAt).toLocaleString(language)}
                        {version.note ? ` · ${version.note}` : ""}
                      </p>
                    </div>
                    {version.isCurrent ? (
                      <span className="px-2 py-1 text-xs rounded-md border border-emerald-300/30 text-emerald-200">
                        {t("currentVersion")}
                      </span>
                    ) : (
                      <button
                        onClick={() => void handleRestoreSubtitleVersion(version.id)}
                        disabled={isRestoringVersion || isActiveRecordGenerating}
                        className="px-3 py-1.5 text-xs rounded-lg border border-indigo-300/30 text-indigo-100 hover:bg-indigo-400/10 disabled:opacity-40 disabled:cursor-not-allowed transition-colors flex items-center gap-1"
                      >
                        {isRestoringVersion ? (
                          <>
                            <Loader2 className="w-3 h-3 animate-spin" />
                            {t("restoring")}
                          </>
                        ) : (
                          <>
                            <RotateCcw className="w-3 h-3" />
                            {t("restoreVersion")}
                          </>
                        )}
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
      {isBackupManagerOpen && (
        <div className="fixed inset-0 z-40 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-2xl max-h-[80vh] overflow-hidden rounded-2xl border border-white/15 bg-slate-950/95 flex flex-col">
            <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">{t("backupManagerTitle")}</h3>
              <button
                onClick={() => setIsBackupManagerOpen(false)}
                className="w-8 h-8 rounded-lg border border-white/15 text-white/70 hover:text-white hover:bg-white/10 transition-colors flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-2">
              {isLoadingBackups ? (
                <div className="text-sm text-white/70 flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {t("loadingBackups")}
                </div>
              ) : backupSnapshots.length === 0 ? (
                <div className="text-sm text-white/50">{t("emptyBackups")}</div>
              ) : (
                backupSnapshots.map((snapshot) => (
                  <label
                    key={snapshot.id}
                    className={`block rounded-xl border px-4 py-3 cursor-pointer transition-colors ${
                      selectedBackupId === snapshot.id
                        ? "border-amber-300/45 bg-amber-400/10"
                        : "border-white/10 bg-white/[0.03] hover:bg-white/[0.06]"
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <input
                        type="radio"
                        name="backupId"
                        className="mt-1"
                        checked={selectedBackupId === snapshot.id}
                        onChange={() => setSelectedBackupId(snapshot.id)}
                      />
                      <div className="min-w-0">
                        <p className="text-sm text-white font-medium truncate">{snapshot.id}</p>
                        <p className="text-xs text-white/55">
                          {new Date(snapshot.createdAt).toLocaleString(language)} · {t("backupRecordCount", { count: snapshot.recordCount })} ·{" "}
                          {t("backupAudioCount", { count: snapshot.audioCount })}
                        </p>
                      </div>
                    </div>
                  </label>
                ))
              )}
            </div>
            <div className="px-5 py-4 border-t border-white/10 flex items-center justify-end gap-2">
              <button
                onClick={() => setIsBackupManagerOpen(false)}
                className="px-3 py-2 rounded-lg border border-white/15 text-sm text-white/75 hover:bg-white/10 transition-colors"
              >
                {t("settingsClose")}
              </button>
              <button
                onClick={() => void restoreSelectedBackup()}
                disabled={!selectedBackupId || isRestoringBackup || isLoadingBackups}
                className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-sm font-medium text-white disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center gap-2"
              >
                {isRestoringBackup ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    {t("restoring")}
                  </>
                ) : (
                  t("restoreSelectedBackup")
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      <SystemSettingsPanel open={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
    </div>
  );
}
