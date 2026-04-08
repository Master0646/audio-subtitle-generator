import express from "express";
import { createServer as createViteServer } from "vite";
import multer from "multer";
import fs from "fs";
import path from "path";
import os from "os";
import dotenv from "dotenv";
import { spawn, type ChildProcess } from "child_process";
import { createInterface } from "readline";
import { once } from "events";
import { randomUUID } from "crypto";
import { createRequire } from "module";
import { GoogleGenAI, Type } from "@google/genai";

dotenv.config({ path: ".env.local" });
dotenv.config();

type Subtitle = {
  start: number;
  end: number;
  text: string;
};

type JobStatus = "queued" | "processing" | "completed" | "failed" | "cancelled";

type TranscriptionJobSource = "chunks" | "record";

type TranscriptionJobLogEntry = {
  id: string;
  timestamp: number;
  message: string;
  progress: number;
};

type JobCheckpointStage = "initial" | "transcribed" | "post-correction";

type TranscriptionJob = {
  id: string;
  source: TranscriptionJobSource;
  fileName: string;
  mimeType: string;
  fileId?: string;
  totalChunks?: number;
  recordId?: string;
  status: JobStatus;
  progress: number;
  message: string;
  logs: TranscriptionJobLogEntry[];
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  finishedAt?: number;
  engine?: string;
  result?: Subtitle[];
  error?: string;
  inputFilePath?: string;
  shouldCleanupInputFile?: boolean;
  cancelRequested?: boolean;
  checkpointStage: JobCheckpointStage;
  checkpointSubtitles?: Subtitle[];
  checkpointOffset: number;
};

type TranscriptionJobRow = {
  id: string;
  source: TranscriptionJobSource;
  file_name: string;
  mime_type: string;
  file_id: string | null;
  total_chunks: number | null;
  record_id: string | null;
  status: JobStatus;
  progress: number;
  message: string;
  engine: string | null;
  error: string | null;
  cancel_requested: number;
  input_file_path: string | null;
  should_cleanup_input_file: number;
  checkpoint_stage: JobCheckpointStage;
  checkpoint_subtitles_json: string | null;
  checkpoint_offset: number;
  result_json: string | null;
  created_at: number;
  updated_at: number;
  started_at: number | null;
  finished_at: number | null;
};

type TranscriptionJobLogRow = {
  id: string;
  job_id: string;
  timestamp: number;
  message: string;
  progress: number;
};

type RecordRow = {
  id: string;
  name: string;
  size: number;
  mime_type: string;
  audio_path: string;
  subtitles_json: string;
  created_at: number;
  updated_at: number;
};

type AudioRecord = {
  id: string;
  name: string;
  size: number;
  type: string;
  subtitles: Subtitle[];
  createdAt: number;
  updatedAt: number;
  audioUrl: string;
};

type SubtitleVersionSource = "transcription" | "restore" | "snapshot";

type SubtitleVersionRow = {
  id: string;
  record_id: string;
  source: SubtitleVersionSource;
  note: string;
  subtitles_json: string;
  segment_count: number;
  created_at: number;
};

type SubtitleVersionSummary = {
  id: string;
  recordId: string;
  source: SubtitleVersionSource;
  note: string;
  segmentCount: number;
  createdAt: number;
  isCurrent: boolean;
};

type BackupSnapshot = {
  id: string;
  createdAt: number;
  recordCount: number;
  audioCount: number;
};

type RestoreResult = {
  backupId: string;
  restoredRecords: number;
  restoredAudios: number;
};

type SystemConfigInputType = "text" | "textarea" | "number" | "boolean" | "select" | "csv";

type SystemConfigField = {
  key: string;
  label: string;
  description: string;
  group: string;
  input: SystemConfigInputType;
  defaultValue: string;
  options?: string[];
  min?: number;
  max?: number;
  allowEmpty?: boolean;
};

type SystemConfigValues = Record<string, string>;

type CloudProvider = "gemini" | "openai-compatible";
type TranscribeEngine = "auto" | "faster-whisper" | CloudProvider;
type PostCorrectionProvider = "auto" | CloudProvider;

type RuntimeConfig = {
  transcribeEngine: TranscribeEngine;
  fallbackCloudProvider: CloudProvider;
  geminiApiKey: string;
  geminiModelCandidates: string[];
  openAiCompatBaseUrl: string;
  openAiCompatApiKey: string;
  openAiCompatTranscribeModelCandidates: string[];
  postCorrectionProvider: PostCorrectionProvider;
  postCorrectionModelCandidates: string[];
  openAiCompatPostCorrectionModelCandidates: string[];
  postCorrectionBatchSize: number;
  transcribeDomainHint: string;
  enableLlmPostCorrection: boolean;
  fasterWhisperModel: string;
  fasterWhisperDevice: string;
  fasterWhisperComputeType: string;
  fasterWhisperBatchSize: number;
  fasterWhisperLanguage: string;
  fasterWhisperBeamSize: number;
  fasterWhisperConditionOnPreviousText: boolean;
  fasterWhisperToSimplified: boolean;
  fasterWhisperInitialPrompt: string;
  fasterWhisperHotwords: string;
};

type JobRuntimeState = {
  abortController: AbortController;
  childProcess?: ChildProcess;
  forceKillTimer?: NodeJS.Timeout;
};

const PORT = Number(process.env.PORT ?? 3000);
const TEMP_UPLOAD_DIR = path.join(os.tmpdir(), "audio-subtitle-generator-uploads");
const DATA_DIR = path.join(process.cwd(), "data");
const AUDIO_DIR = path.join(DATA_DIR, "audio");
const BACKUP_DIR = path.join(DATA_DIR, "backups");
const DB_PATH = path.join(DATA_DIR, "records.db");
const PYTHON_BIN = process.env.PYTHON_BIN ?? "python3";
const WHISPER_WORKER_PATH = path.join(process.cwd(), "scripts", "transcribe_faster_whisper.py");
const upload = multer({ dest: TEMP_UPLOAD_DIR });

const DEFAULT_GEMINI_MODELS = ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-3-flash-preview"];
const DEFAULT_OPENAI_COMPAT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_OPENAI_COMPAT_TRANSCRIBE_MODELS = ["gpt-4o-mini-transcribe", "whisper-1"];
const DEFAULT_OPENAI_COMPAT_POST_CORRECTION_MODELS = ["gpt-4.1-mini", "gpt-4o-mini", "gpt-4.1-nano"];

const RETRY_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 1200;
const JOB_RETENTION_MS = 30 * 60 * 1000;
const JOB_LOG_RETENTION = 320;
const DEFAULT_POST_CORRECTION_MODELS = [
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-3-flash-preview",
];

const SYSTEM_CONFIG_FIELDS: SystemConfigField[] = [
  {
    key: "TRANSCRIBE_ENGINE",
    label: "Transcription Engine",
    description: "Choose local, cloud, or auto fallback mode.",
    group: "General",
    input: "select",
    options: ["auto", "faster-whisper", "gemini", "openai-compatible"],
    defaultValue: (process.env.TRANSCRIBE_ENGINE ?? "auto").trim().toLowerCase(),
  },
  {
    key: "TRANSCRIBE_CLOUD_PROVIDER",
    label: "Auto Fallback Cloud Provider",
    description: "Cloud provider used when TRANSCRIBE_ENGINE=auto and local engine fails.",
    group: "General",
    input: "select",
    options: ["gemini", "openai-compatible"],
    defaultValue: (process.env.TRANSCRIBE_CLOUD_PROVIDER ?? "gemini").trim().toLowerCase(),
  },
  {
    key: "GEMINI_API_KEY",
    label: "Gemini API Key",
    description: "API key used for Gemini transcription and Gemini post-correction.",
    group: "General",
    input: "text",
    allowEmpty: true,
    defaultValue: (process.env.GEMINI_API_KEY ?? "").trim(),
  },
  {
    key: "GEMINI_MODEL",
    label: "Gemini Models",
    description: "Comma-separated candidates used for Gemini transcription fallback.",
    group: "General",
    input: "csv",
    defaultValue: (process.env.GEMINI_MODEL ?? DEFAULT_GEMINI_MODELS.join(",")).trim(),
  },
  {
    key: "OPENAI_COMPAT_BASE_URL",
    label: "OpenAI-Compatible Base URL",
    description:
      "Base URL for OpenAI-compatible APIs (OpenAI/Groq/Qwen/DashScope/Ollama/vLLM/OneAPI, etc).",
    group: "OpenAI Compatible",
    input: "text",
    defaultValue: (process.env.OPENAI_COMPAT_BASE_URL ?? process.env.OPENAI_BASE_URL ?? DEFAULT_OPENAI_COMPAT_BASE_URL)
      .trim(),
  },
  {
    key: "OPENAI_COMPAT_API_KEY",
    label: "OpenAI-Compatible API Key",
    description: "API key used for OpenAI-compatible transcription and post-correction.",
    group: "OpenAI Compatible",
    input: "text",
    allowEmpty: true,
    defaultValue: (process.env.OPENAI_COMPAT_API_KEY ?? process.env.OPENAI_API_KEY ?? "").trim(),
  },
  {
    key: "OPENAI_COMPAT_TRANSCRIBE_MODEL",
    label: "OpenAI-Compatible Transcription Models",
    description: "Comma-separated model candidates for /audio/transcriptions endpoint.",
    group: "OpenAI Compatible",
    input: "csv",
    defaultValue: (
      process.env.OPENAI_COMPAT_TRANSCRIBE_MODEL ??
      process.env.OPENAI_TRANSCRIBE_MODEL ??
      DEFAULT_OPENAI_COMPAT_TRANSCRIBE_MODELS.join(",")
    ).trim(),
  },
  {
    key: "FASTER_WHISPER_MODEL",
    label: "Whisper Model",
    description: "Model size/name, for example tiny/base/small/medium/large-v3.",
    group: "Faster Whisper",
    input: "text",
    defaultValue: (process.env.FASTER_WHISPER_MODEL ?? "small").trim(),
  },
  {
    key: "FASTER_WHISPER_DEVICE",
    label: "Whisper Device",
    description: "Execution device for faster-whisper.",
    group: "Faster Whisper",
    input: "select",
    options: ["auto", "cpu", "cuda", "mps"],
    defaultValue: (process.env.FASTER_WHISPER_DEVICE ?? "auto").trim().toLowerCase(),
  },
  {
    key: "FASTER_WHISPER_COMPUTE_TYPE",
    label: "Whisper Compute Type",
    description: "Compute precision for faster-whisper.",
    group: "Faster Whisper",
    input: "select",
    options: ["int8", "int8_float16", "int16", "float16", "float32"],
    defaultValue: (process.env.FASTER_WHISPER_COMPUTE_TYPE ?? "int8").trim().toLowerCase(),
  },
  {
    key: "FASTER_WHISPER_BATCH_SIZE",
    label: "Whisper Batch Size",
    description: "Higher values can improve throughput but use more memory.",
    group: "Faster Whisper",
    input: "number",
    min: 1,
    max: 64,
    defaultValue: (process.env.FASTER_WHISPER_BATCH_SIZE ?? "8").trim(),
  },
  {
    key: "FASTER_WHISPER_LANGUAGE",
    label: "Whisper Language",
    description: "Language code like zh/en, or auto for automatic detection.",
    group: "Faster Whisper",
    input: "text",
    defaultValue: (process.env.FASTER_WHISPER_LANGUAGE ?? "zh").trim(),
  },
  {
    key: "FASTER_WHISPER_BEAM_SIZE",
    label: "Whisper Beam Size",
    description: "Beam search size used by faster-whisper.",
    group: "Faster Whisper",
    input: "number",
    min: 1,
    max: 20,
    defaultValue: (process.env.FASTER_WHISPER_BEAM_SIZE ?? "5").trim(),
  },
  {
    key: "FASTER_WHISPER_CONDITION_ON_PREVIOUS_TEXT",
    label: "Condition On Previous Text",
    description: "Carry prior context between segments.",
    group: "Faster Whisper",
    input: "boolean",
    defaultValue: (process.env.FASTER_WHISPER_CONDITION_ON_PREVIOUS_TEXT ?? "true").trim(),
  },
  {
    key: "FASTER_WHISPER_TO_SIMPLIFIED",
    label: "Convert To Simplified Chinese",
    description: "Convert output text to Simplified Chinese with OpenCC when available.",
    group: "Faster Whisper",
    input: "boolean",
    defaultValue: (process.env.FASTER_WHISPER_TO_SIMPLIFIED ?? "true").trim(),
  },
  {
    key: "FASTER_WHISPER_INITIAL_PROMPT",
    label: "Initial Prompt",
    description: "Optional prompt used to steer decoding style.",
    group: "Faster Whisper",
    input: "textarea",
    defaultValue: (
      process.env.FASTER_WHISPER_INITIAL_PROMPT ??
      "请输出简体中文字幕，保留原句语义并合理断句。"
    ).trim(),
  },
  {
    key: "FASTER_WHISPER_HOTWORDS",
    label: "Hotwords",
    description: "Comma-separated domain terms to boost recognition.",
    group: "Faster Whisper",
    input: "csv",
    defaultValue: (process.env.FASTER_WHISPER_HOTWORDS ?? "").trim(),
  },
  {
    key: "TRANSCRIBE_ENABLE_LLM_POST_CORRECTION",
    label: "Enable LLM Post Correction",
    description: "Apply a second-pass correction step after ASR output.",
    group: "Post Correction",
    input: "boolean",
    defaultValue: (process.env.TRANSCRIBE_ENABLE_LLM_POST_CORRECTION ?? "true").trim(),
  },
  {
    key: "TRANSCRIBE_POST_CORRECTION_PROVIDER",
    label: "Post Correction Provider",
    description: "Provider for LLM post-correction. auto uses active cloud provider.",
    group: "Post Correction",
    input: "select",
    options: ["auto", "gemini", "openai-compatible"],
    defaultValue: (process.env.TRANSCRIBE_POST_CORRECTION_PROVIDER ?? "auto").trim().toLowerCase(),
  },
  {
    key: "TRANSCRIBE_POST_CORRECTION_MODEL",
    label: "Post Correction Models",
    description: "Comma-separated Gemini model candidates for post-correction.",
    group: "Post Correction",
    input: "csv",
    defaultValue: (process.env.TRANSCRIBE_POST_CORRECTION_MODEL ?? DEFAULT_POST_CORRECTION_MODELS.join(",")).trim(),
  },
  {
    key: "OPENAI_COMPAT_POST_CORRECTION_MODEL",
    label: "OpenAI-Compatible Post Correction Models",
    description: "Comma-separated OpenAI-compatible model candidates for post-correction.",
    group: "OpenAI Compatible",
    input: "csv",
    defaultValue: (
      process.env.OPENAI_COMPAT_POST_CORRECTION_MODEL ??
      process.env.OPENAI_POST_CORRECTION_MODEL ??
      DEFAULT_OPENAI_COMPAT_POST_CORRECTION_MODELS.join(",")
    ).trim(),
  },
  {
    key: "TRANSCRIBE_POST_CORRECTION_BATCH_SIZE",
    label: "Post Correction Batch Size",
    description: "Batch size for LLM post-correction requests.",
    group: "Post Correction",
    input: "number",
    min: 20,
    max: 150,
    defaultValue: (process.env.TRANSCRIBE_POST_CORRECTION_BATCH_SIZE ?? "80").trim(),
  },
  {
    key: "TRANSCRIBE_DOMAIN_HINT",
    label: "Domain Hint",
    description: "Optional domain context used during post-correction.",
    group: "Post Correction",
    input: "textarea",
    defaultValue: (process.env.TRANSCRIBE_DOMAIN_HINT ?? "").trim(),
  },
];

const SYSTEM_CONFIG_FIELD_MAP = new Map<string, SystemConfigField>(
  SYSTEM_CONFIG_FIELDS.map((field) => [field.key, field])
);

const SYSTEM_CONFIG_DEFAULTS: SystemConfigValues = Object.fromEntries(
  SYSTEM_CONFIG_FIELDS.map((field) => [field.key, field.defaultValue])
);

const MIME_EXTENSIONS: Record<string, string> = {
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/webm": ".webm",
  "audio/ogg": ".ogg",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/aac": ".aac",
  "audio/flac": ".flac",
};

for (const dir of [TEMP_UPLOAD_DIR, DATA_DIR, AUDIO_DIR, BACKUP_DIR]) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

const require = createRequire(import.meta.url);
const BetterSqlite3 = require("better-sqlite3") as any;
const db = new BetterSqlite3(DB_PATH);

db.pragma("foreign_keys = ON");
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS records (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    mime_type TEXT NOT NULL,
    audio_path TEXT NOT NULL,
    subtitles_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_records_created_at ON records(created_at DESC);

  CREATE TABLE IF NOT EXISTS system_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_system_settings_updated_at ON system_settings(updated_at DESC);

  CREATE TABLE IF NOT EXISTS subtitle_versions (
    id TEXT PRIMARY KEY,
    record_id TEXT NOT NULL,
    source TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    subtitles_json TEXT NOT NULL,
    segment_count INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY(record_id) REFERENCES records(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_subtitle_versions_record_created_at
    ON subtitle_versions(record_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS transcription_jobs (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    file_id TEXT,
    total_chunks INTEGER,
    record_id TEXT,
    status TEXT NOT NULL,
    progress INTEGER NOT NULL DEFAULT 0,
    message TEXT NOT NULL DEFAULT '',
    engine TEXT,
    error TEXT,
    cancel_requested INTEGER NOT NULL DEFAULT 0,
    input_file_path TEXT,
    should_cleanup_input_file INTEGER NOT NULL DEFAULT 0,
    checkpoint_stage TEXT NOT NULL DEFAULT 'initial',
    checkpoint_subtitles_json TEXT,
    checkpoint_offset INTEGER NOT NULL DEFAULT 0,
    result_json TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER,
    FOREIGN KEY(record_id) REFERENCES records(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_transcription_jobs_record_status
    ON transcription_jobs(record_id, status, updated_at DESC);

  CREATE INDEX IF NOT EXISTS idx_transcription_jobs_status_updated
    ON transcription_jobs(status, updated_at DESC);

  CREATE TABLE IF NOT EXISTS transcription_job_logs (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    record_id TEXT,
    timestamp INTEGER NOT NULL,
    message TEXT NOT NULL,
    progress INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(job_id) REFERENCES transcription_jobs(id) ON DELETE CASCADE,
    FOREIGN KEY(record_id) REFERENCES records(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_transcription_job_logs_job_time
    ON transcription_job_logs(job_id, timestamp ASC);

  CREATE INDEX IF NOT EXISTS idx_transcription_job_logs_record_time
    ON transcription_job_logs(record_id, timestamp DESC);
`);

const jobs = new Map<string, TranscriptionJob>();
const jobCleanupTimers = new Map<string, NodeJS.Timeout>();
const jobRuntimes = new Map<string, JobRuntimeState>();

function sanitizeCsvList(raw: string): string {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .join(",");
}

function parseBooleanFlag(raw: string | undefined, fallback: boolean): boolean {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (["1", "true", "on", "yes", "y"].includes(normalized)) return true;
  if (["0", "false", "off", "no", "n"].includes(normalized)) return false;
  return fallback;
}

function parseIntegerInRange(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(raw ?? "");
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function toModelCandidates(raw: string | undefined, fallback: string[]): string[] {
  const configured = (raw ?? "")
    .split(",")
    .map((model) => model.trim())
    .filter(Boolean);
  return configured.length > 0 ? configured : fallback;
}

function normalizeCloudProvider(raw: string | undefined, fallback: CloudProvider): CloudProvider {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "openai-compatible") return "openai-compatible";
  if (value === "gemini") return "gemini";
  return fallback;
}

function normalizePostCorrectionProvider(
  raw: string | undefined,
  fallback: PostCorrectionProvider
): PostCorrectionProvider {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "openai-compatible") return "openai-compatible";
  if (value === "gemini") return "gemini";
  if (value === "auto") return "auto";
  return fallback;
}

function normalizeBaseUrl(raw: string | undefined, fallback: string): string {
  const value = (raw ?? "").trim() || fallback;
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

function listStoredSystemConfigRows(): Array<{ key: string; value: string; updated_at: number }> {
  return db.prepare(`SELECT key, value, updated_at FROM system_settings`).all() as Array<{
    key: string;
    value: string;
    updated_at: number;
  }>;
}

function getSystemConfigValues(): SystemConfigValues {
  const merged: SystemConfigValues = { ...SYSTEM_CONFIG_DEFAULTS };
  for (const row of listStoredSystemConfigRows()) {
    if (!SYSTEM_CONFIG_FIELD_MAP.has(row.key)) continue;
    merged[row.key] = String(row.value ?? "");
  }
  return merged;
}

function normalizeSystemConfigValue(field: SystemConfigField, incoming: unknown): string {
  switch (field.input) {
    case "boolean": {
      if (typeof incoming === "boolean") {
        return incoming ? "true" : "false";
      }
      const raw = String(incoming ?? "").trim().toLowerCase();
      if (["1", "true", "on", "yes", "y"].includes(raw)) return "true";
      if (["0", "false", "off", "no", "n"].includes(raw)) return "false";
      throw new Error(`${field.label} expects a boolean value.`);
    }
    case "number": {
      const raw = String(incoming ?? "").trim();
      if (!raw) {
        if (field.allowEmpty) return "";
        throw new Error(`${field.label} cannot be empty.`);
      }

      const parsed = Number(raw);
      if (!Number.isInteger(parsed)) {
        throw new Error(`${field.label} expects an integer.`);
      }
      if (typeof field.min === "number" && parsed < field.min) {
        throw new Error(`${field.label} must be >= ${field.min}.`);
      }
      if (typeof field.max === "number" && parsed > field.max) {
        throw new Error(`${field.label} must be <= ${field.max}.`);
      }
      return String(parsed);
    }
    case "select": {
      const raw = String(incoming ?? "").trim().toLowerCase();
      const options = field.options ?? [];
      if (!options.includes(raw)) {
        throw new Error(`${field.label} must be one of: ${options.join(", ")}.`);
      }
      return raw;
    }
    case "csv":
      return sanitizeCsvList(String(incoming ?? ""));
    case "text":
    case "textarea":
    default:
      return String(incoming ?? "").trim();
  }
}

function normalizeSystemConfigPatch(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid payload: expected an object.");
  }

  const entries = Object.entries(raw as Record<string, unknown>);
  const normalized: Record<string, string> = {};
  for (const [key, value] of entries) {
    const field = SYSTEM_CONFIG_FIELD_MAP.get(key);
    if (!field) {
      throw new Error(`Unsupported setting key: ${key}`);
    }
    normalized[key] = normalizeSystemConfigValue(field, value);
  }

  return normalized;
}

function updateSystemConfigValues(patch: Record<string, string>): SystemConfigValues {
  const entries = Object.entries(patch);
  if (entries.length === 0) {
    return getSystemConfigValues();
  }

  const now = Date.now();
  const stmt = db.prepare(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_at = excluded.updated_at`
  );

  const tx = db.transaction((items: Array<[string, string]>) => {
    for (const [key, value] of items) {
      stmt.run(key, value, now);
    }
  });
  tx(entries);

  return getSystemConfigValues();
}

function resolveRuntimeConfig(): RuntimeConfig {
  const values = getSystemConfigValues();
  const modeRaw = (values.TRANSCRIBE_ENGINE ?? "auto").trim().toLowerCase();
  const fallbackCloudProvider = normalizeCloudProvider(values.TRANSCRIBE_CLOUD_PROVIDER, "gemini");
  const transcribeEngine: RuntimeConfig["transcribeEngine"] =
    modeRaw === "faster-whisper" || modeRaw === "gemini" || modeRaw === "openai-compatible"
      ? modeRaw
      : "auto";
  const openAiCompatBaseUrl = normalizeBaseUrl(values.OPENAI_COMPAT_BASE_URL, DEFAULT_OPENAI_COMPAT_BASE_URL);
  const postCorrectionProvider = normalizePostCorrectionProvider(
    values.TRANSCRIBE_POST_CORRECTION_PROVIDER,
    "auto"
  );

  return {
    transcribeEngine,
    fallbackCloudProvider,
    geminiApiKey: (values.GEMINI_API_KEY ?? process.env.GEMINI_API_KEY ?? "").trim(),
    geminiModelCandidates: toModelCandidates(values.GEMINI_MODEL, DEFAULT_GEMINI_MODELS),
    openAiCompatBaseUrl,
    openAiCompatApiKey: (values.OPENAI_COMPAT_API_KEY ?? process.env.OPENAI_COMPAT_API_KEY ?? process.env.OPENAI_API_KEY ?? "").trim(),
    openAiCompatTranscribeModelCandidates: toModelCandidates(
      values.OPENAI_COMPAT_TRANSCRIBE_MODEL,
      DEFAULT_OPENAI_COMPAT_TRANSCRIBE_MODELS
    ),
    postCorrectionProvider,
    postCorrectionModelCandidates: toModelCandidates(
      values.TRANSCRIBE_POST_CORRECTION_MODEL,
      DEFAULT_POST_CORRECTION_MODELS
    ),
    openAiCompatPostCorrectionModelCandidates: toModelCandidates(
      values.OPENAI_COMPAT_POST_CORRECTION_MODEL,
      DEFAULT_OPENAI_COMPAT_POST_CORRECTION_MODELS
    ),
    postCorrectionBatchSize: parseIntegerInRange(
      values.TRANSCRIBE_POST_CORRECTION_BATCH_SIZE,
      80,
      20,
      150
    ),
    transcribeDomainHint: (values.TRANSCRIBE_DOMAIN_HINT ?? "").trim(),
    enableLlmPostCorrection: parseBooleanFlag(values.TRANSCRIBE_ENABLE_LLM_POST_CORRECTION, true),
    fasterWhisperModel: (values.FASTER_WHISPER_MODEL ?? "small").trim() || "small",
    fasterWhisperDevice: (values.FASTER_WHISPER_DEVICE ?? "auto").trim() || "auto",
    fasterWhisperComputeType: (values.FASTER_WHISPER_COMPUTE_TYPE ?? "int8").trim() || "int8",
    fasterWhisperBatchSize: parseIntegerInRange(values.FASTER_WHISPER_BATCH_SIZE, 8, 1, 64),
    fasterWhisperLanguage: (values.FASTER_WHISPER_LANGUAGE ?? "zh").trim() || "zh",
    fasterWhisperBeamSize: parseIntegerInRange(values.FASTER_WHISPER_BEAM_SIZE, 5, 1, 20),
    fasterWhisperConditionOnPreviousText: parseBooleanFlag(
      values.FASTER_WHISPER_CONDITION_ON_PREVIOUS_TEXT,
      true
    ),
    fasterWhisperToSimplified: parseBooleanFlag(values.FASTER_WHISPER_TO_SIMPLIFIED, true),
    fasterWhisperInitialPrompt: values.FASTER_WHISPER_INITIAL_PROMPT ?? "",
    fasterWhisperHotwords: sanitizeCsvList(values.FASTER_WHISPER_HOTWORDS ?? ""),
  };
}

function getErrorText(error: unknown): string {
  const base = error instanceof Error ? error.message : String(error);
  const name =
    typeof error === "object" && error !== null && "name" in error
      ? String((error as { name: unknown }).name ?? "")
      : "";
  const cause =
    typeof error === "object" && error !== null && "cause" in error
      ? String((error as { cause: unknown }).cause ?? "")
      : "";
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code ?? "")
      : "";
  return [name, base, cause, code].filter(Boolean).join(" ");
}

class JobCancelledError extends Error {
  constructor(message = "Transcription was cancelled.") {
    super(message);
    this.name = "JobCancelledError";
  }
}

function isAbortError(error: unknown): boolean {
  const message = getErrorText(error).toLowerCase();
  return (
    message.includes("abort") ||
    message.includes("apiuseraborterror") ||
    message.includes("aborted") ||
    message.includes("cancelled") ||
    message.includes("canceled")
  );
}

function isJobCancellationError(error: unknown): boolean {
  return error instanceof JobCancelledError || isAbortError(error);
}

function getJobRuntime(jobId: string): JobRuntimeState | undefined {
  return jobRuntimes.get(jobId);
}

function registerJobRuntime(jobId: string): JobRuntimeState {
  const runtime: JobRuntimeState = {
    abortController: new AbortController(),
  };
  jobRuntimes.set(jobId, runtime);
  return runtime;
}

function setJobChildProcess(jobId: string, childProcess: ChildProcess) {
  const runtime = getJobRuntime(jobId);
  if (!runtime) return;
  runtime.childProcess = childProcess;
}

function clearJobRuntime(jobId: string) {
  const runtime = jobRuntimes.get(jobId);
  if (!runtime) return;
  if (runtime.forceKillTimer) {
    clearTimeout(runtime.forceKillTimer);
  }
  jobRuntimes.delete(jobId);
}

function assertJobNotCancelled(jobId: string) {
  const job = jobs.get(jobId);
  if (!job) {
    throw new JobCancelledError("Transcription job no longer exists.");
  }
  if (job.cancelRequested || job.status === "cancelled") {
    throw new JobCancelledError("Transcription was cancelled by user.");
  }
}

function requestJobCancellation(jobId: string): TranscriptionJob | null {
  const job = jobs.get(jobId);
  if (!job) return null;

  if (job.status === "completed" || job.status === "failed" || job.status === "cancelled") {
    return job;
  }

  updateJob(jobId, {
    cancelRequested: true,
    message: "Cancellation requested...",
  });

  const runtime = getJobRuntime(jobId);
  if (runtime) {
    runtime.abortController.abort();
    if (runtime.childProcess && runtime.childProcess.exitCode === null) {
      runtime.childProcess.kill("SIGTERM");
      runtime.forceKillTimer = setTimeout(() => {
        if (runtime.childProcess && runtime.childProcess.exitCode === null) {
          runtime.childProcess.kill("SIGKILL");
        }
      }, 1500);
    }
  }

  return jobs.get(jobId) ?? null;
}

function shouldRetryRequest(error: unknown): boolean {
  if (isJobCancellationError(error)) {
    return false;
  }
  const message = getErrorText(error).toLowerCase();
  return (
    message.includes("fetch failed") ||
    message.includes("und_err_socket") ||
    message.includes("econnreset") ||
    message.includes("etimedout") ||
    message.includes("resource_exhausted") ||
    message.includes("429") ||
    message.includes("503")
  );
}

function shouldTryNextModel(error: unknown): boolean {
  if (isJobCancellationError(error)) {
    return false;
  }
  const message = getErrorText(error).toLowerCase();
  return (
    message.includes("not_found") ||
    message.includes("not found") ||
    message.includes("resource_exhausted") ||
    message.includes("quota") ||
    message.includes("rate limit") ||
    message.includes("429") ||
    message.includes("503") ||
    message.includes("fetch failed") ||
    message.includes("und_err_socket")
  );
}

function getCloudProviderForJob(runtimeConfig: RuntimeConfig): CloudProvider {
  if (runtimeConfig.transcribeEngine === "gemini" || runtimeConfig.transcribeEngine === "openai-compatible") {
    return runtimeConfig.transcribeEngine;
  }
  return runtimeConfig.fallbackCloudProvider;
}

function getPostCorrectionProvider(runtimeConfig: RuntimeConfig): CloudProvider {
  if (runtimeConfig.postCorrectionProvider !== "auto") {
    return runtimeConfig.postCorrectionProvider;
  }
  return getCloudProviderForJob(runtimeConfig);
}

async function extractHttpResponseError(response: Response): Promise<string> {
  const statusLine = `HTTP ${response.status} ${response.statusText || ""}`.trim();
  let detail = "";
  try {
    const payload = await response.json();
    if (typeof payload?.error === "string" && payload.error.trim()) {
      detail = payload.error.trim();
    } else if (typeof payload?.error?.message === "string" && payload.error.message.trim()) {
      detail = payload.error.message.trim();
    } else if (typeof payload?.message === "string" && payload.message.trim()) {
      detail = payload.message.trim();
    }
  } catch {
    try {
      const rawText = (await response.text()).trim();
      if (rawText) {
        detail = rawText.length > 220 ? `${rawText.slice(0, 220)}...` : rawText;
      }
    } catch {
      // ignore payload parse errors
    }
  }

  return detail ? `${statusLine} - ${detail}` : statusLine;
}

function toStringContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) {
          return String((part as any).text ?? "");
        }
        return "";
      })
      .join("\n")
      .trim();
  }
  return "";
}

function extractFirstJsonArray(text: string): string | null {
  const content = text.trim();
  if (!content) return null;

  if (content.startsWith("[") && content.endsWith("]")) {
    return content;
  }

  const fenced = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(content);
  if (fenced?.[1]) {
    const candidate = fenced[1].trim();
    if (candidate.startsWith("[") && candidate.endsWith("]")) {
      return candidate;
    }
  }

  const start = content.indexOf("[");
  const end = content.lastIndexOf("]");
  if (start >= 0 && end > start) {
    return content.slice(start, end + 1).trim();
  }

  return null;
}

function normalizeOpenAiTranscriptionPayload(raw: unknown): Subtitle[] {
  if (Array.isArray(raw)) {
    return normalizeSubtitles(raw);
  }

  const payload = raw as Record<string, unknown> | null;
  if (!payload || typeof payload !== "object") {
    throw new Error("OpenAI-compatible transcription returned invalid payload.");
  }

  const segments = payload.segments;
  if (Array.isArray(segments) && segments.length > 0) {
    return normalizeSubtitles(
      segments.map((item) => ({
        start: Number((item as any)?.start ?? 0),
        end: Number((item as any)?.end ?? 0),
        text: String((item as any)?.text ?? ""),
      }))
    );
  }

  const text = String(payload.text ?? "").trim();
  if (text) {
    const duration = Number(payload.duration ?? 8);
    return normalizeSubtitles([{ start: 0, end: Number.isFinite(duration) ? Math.max(duration, 1) : 8, text }]);
  }

  throw new Error("OpenAI-compatible transcription response does not include usable segments.");
}

function normalizeSubtitles(raw: unknown): Subtitle[] {
  if (!Array.isArray(raw)) {
    throw new Error("Invalid subtitle payload: expected array");
  }

  return raw
    .map((item) => {
      const start = Number((item as any)?.start);
      const end = Number((item as any)?.end);
      const text = String((item as any)?.text ?? "").trim();
      return { start, end, text };
    })
    .filter((item) => Number.isFinite(item.start) && Number.isFinite(item.end) && item.text.length > 0)
    .map((item) => ({
      start: Math.max(0, item.start),
      end: Math.max(item.start, item.end),
      text: item.text,
    }))
    .sort((a, b) => a.start - b.start);
}

function parseStoredSubtitles(raw: string): Subtitle[] {
  try {
    const parsed = JSON.parse(raw);
    return normalizeSubtitles(parsed);
  } catch {
    return [];
  }
}

function serializeSubtitles(subtitles: Subtitle[]): string {
  return JSON.stringify(normalizeSubtitles(subtitles));
}

function subtitlesEqual(a: Subtitle[], b: Subtitle[]): boolean {
  return serializeSubtitles(a) === serializeSubtitles(b);
}

function countChineseChars(input: string): number {
  return input.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
}

function decodePotentialMojibakeName(name: string): string {
  if (!name) return name;

  try {
    const decoded = Buffer.from(name, "latin1").toString("utf8");
    if (decoded.includes("\uFFFD")) {
      return name;
    }

    const originalChinese = countChineseChars(name);
    const decodedChinese = countChineseChars(decoded);
    if (decodedChinese > originalChinese) {
      return decoded;
    }
  } catch {
    return name;
  }

  return name;
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function mergeCorrectedBatch(original: Subtitle[], corrected: unknown): Subtitle[] {
  if (!Array.isArray(corrected) || corrected.length !== original.length) {
    throw new Error("Post-correction output size mismatch.");
  }

  return original.map((item, index) => {
    const nextText = normalizeText(String((corrected[index] as any)?.text ?? item.text));
    return {
      start: item.start,
      end: item.end,
      text: nextText || item.text,
    };
  });
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function withRetries<T>(
  operationName: string,
  fn: () => Promise<T>,
  maxAttempts = RETRY_ATTEMPTS
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (isJobCancellationError(error)) {
        throw error;
      }
      lastError = error;
      const canRetry = shouldRetryRequest(error) && attempt < maxAttempts;
      if (!canRetry) {
        throw error;
      }
      const delayMs = RETRY_BASE_DELAY_MS * attempt;
      console.warn(
        `${operationName} failed (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms...`,
        getErrorText(error)
      );
      await sleep(delayMs);
    }
  }

  throw lastError ?? new Error(`${operationName} failed`);
}

function toAudioRecord(row: RecordRow): AudioRecord {
  return {
    id: row.id,
    name: decodePotentialMojibakeName(row.name),
    size: Number(row.size),
    type: row.mime_type,
    subtitles: parseStoredSubtitles(row.subtitles_json),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    audioUrl: `/api/records/${row.id}/audio`,
  };
}

function getRecordRow(id: string): RecordRow | null {
  const row = db
    .prepare(
      `SELECT id, name, size, mime_type, audio_path, subtitles_json, created_at, updated_at
       FROM records
       WHERE id = ?`
    )
    .get(id) as RecordRow | undefined;

  return row ?? null;
}

function listRecordRows(): RecordRow[] {
  return db
    .prepare(
      `SELECT id, name, size, mime_type, audio_path, subtitles_json, created_at, updated_at
       FROM records
       ORDER BY created_at DESC`
    )
    .all() as RecordRow[];
}

function listSubtitleVersionRows(recordId: string): SubtitleVersionRow[] {
  return db
    .prepare(
      `SELECT id, record_id, source, note, subtitles_json, segment_count, created_at
       FROM subtitle_versions
       WHERE record_id = ?
       ORDER BY created_at DESC`
    )
    .all(recordId) as SubtitleVersionRow[];
}

function getSubtitleVersionRow(recordId: string, versionId: string): SubtitleVersionRow | null {
  const row = db
    .prepare(
      `SELECT id, record_id, source, note, subtitles_json, segment_count, created_at
       FROM subtitle_versions
       WHERE record_id = ? AND id = ?`
    )
    .get(recordId, versionId) as SubtitleVersionRow | undefined;
  return row ?? null;
}

function createSubtitleVersionSnapshot(params: {
  recordId: string;
  subtitles: Subtitle[];
  source: SubtitleVersionSource;
  note?: string;
}): SubtitleVersionRow {
  const normalized = normalizeSubtitles(params.subtitles);
  const serialized = JSON.stringify(normalized);
  const now = Date.now();
  const id = randomUUID();

  db.prepare(
    `INSERT INTO subtitle_versions (id, record_id, source, note, subtitles_json, segment_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.recordId,
    params.source,
    String(params.note ?? "").trim(),
    serialized,
    normalized.length,
    now
  );

  const row = getSubtitleVersionRow(params.recordId, id);
  if (!row) {
    throw new Error("Failed to create subtitle version.");
  }
  return row;
}

function listSubtitleVersionSummaries(recordId: string): SubtitleVersionSummary[] {
  const row = getRecordRow(recordId);
  if (!row) return [];

  const currentSerialized = serializeSubtitles(parseStoredSubtitles(row.subtitles_json));
  return listSubtitleVersionRows(recordId).map((item) => ({
    id: item.id,
    recordId: item.record_id,
    source: item.source,
    note: item.note,
    segmentCount: Number(item.segment_count) || 0,
    createdAt: Number(item.created_at),
    isCurrent: currentSerialized === serializeSubtitles(parseStoredSubtitles(item.subtitles_json)),
  }));
}

function insertRecord(params: {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  audioPath: string;
  subtitles: Subtitle[];
}): RecordRow {
  const now = Date.now();

  db.prepare(
    `INSERT INTO records (id, name, size, mime_type, audio_path, subtitles_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.id,
    params.name,
    params.size,
    params.mimeType,
    params.audioPath,
    JSON.stringify(params.subtitles),
    now,
    now
  );

  const inserted = getRecordRow(params.id);
  if (!inserted) {
    throw new Error("Failed to load inserted record.");
  }
  return inserted;
}

function updateRecordSubtitlesById(id: string, subtitles: Subtitle[]): RecordRow | null {
  const now = Date.now();

  const result = db
    .prepare(
      `UPDATE records
       SET subtitles_json = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(JSON.stringify(subtitles), now, id);

  if (result.changes === 0) {
    return null;
  }

  return getRecordRow(id);
}

function persistTranscriptionResult(recordId: string, subtitles: Subtitle[], engine?: string): RecordRow | null {
  const record = getRecordRow(recordId);
  if (!record) return null;

  const currentSubtitles = parseStoredSubtitles(record.subtitles_json);
  if (currentSubtitles.length > 0 && !subtitlesEqual(currentSubtitles, subtitles)) {
    createSubtitleVersionSnapshot({
      recordId,
      subtitles: currentSubtitles,
      source: "snapshot",
      note: "Auto snapshot before regeneration.",
    });
  }

  const updated = updateRecordSubtitlesById(recordId, subtitles);
  if (!updated) return null;

  createSubtitleVersionSnapshot({
    recordId,
    subtitles,
    source: "transcription",
    note: engine ? `Engine: ${engine}` : "",
  });

  return updated;
}

function restoreSubtitleVersionById(recordId: string, versionId: string): RecordRow | null {
  const record = getRecordRow(recordId);
  if (!record) return null;

  const version = getSubtitleVersionRow(recordId, versionId);
  if (!version) return null;

  const currentSubtitles = parseStoredSubtitles(record.subtitles_json);
  const targetSubtitles = parseStoredSubtitles(version.subtitles_json);

  if (!subtitlesEqual(currentSubtitles, targetSubtitles) && currentSubtitles.length > 0) {
    createSubtitleVersionSnapshot({
      recordId,
      subtitles: currentSubtitles,
      source: "snapshot",
      note: `Auto snapshot before restoring version ${versionId}.`,
    });
  }

  const updated = updateRecordSubtitlesById(recordId, targetSubtitles);
  if (!updated) return null;

  createSubtitleVersionSnapshot({
    recordId,
    subtitles: targetSubtitles,
    source: "restore",
    note: `Restored from version ${versionId}.`,
  });

  return updated;
}

function deleteRecordById(id: string): RecordRow | null {
  const existing = getRecordRow(id);
  if (!existing) {
    return null;
  }

  db.prepare(`DELETE FROM subtitle_versions WHERE record_id = ?`).run(id);
  db.prepare(`DELETE FROM records WHERE id = ?`).run(id);
  return existing;
}

function sanitizeExtension(ext: string): string {
  if (!ext) return "";
  const lower = ext.toLowerCase();
  if (!/^\.[a-z0-9]{1,10}$/.test(lower)) {
    return "";
  }
  return lower;
}

function resolveAudioExtension(mimeType: string, fileName: string): string {
  const fromName = sanitizeExtension(path.extname(fileName));
  if (fromName) {
    return fromName;
  }

  const fromMime = MIME_EXTENSIONS[mimeType.toLowerCase()];
  if (fromMime) {
    return fromMime;
  }

  return ".media";
}

async function moveFile(sourcePath: string, targetPath: string) {
  try {
    await fs.promises.rename(sourcePath, targetPath);
  } catch {
    await fs.promises.copyFile(sourcePath, targetPath);
    await fs.promises.rm(sourcePath, { force: true });
  }
}

function getBackupPaths(backupId: string) {
  const baseDir = path.join(BACKUP_DIR, backupId);
  return {
    baseDir,
    dbPath: path.join(baseDir, "records.db"),
    audioDir: path.join(baseDir, "audio"),
    metaPath: path.join(baseDir, "meta.json"),
  };
}

function tableExists(sqlite: any, tableName: string): boolean {
  const row = sqlite
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1`)
    .get(tableName) as { name?: string } | undefined;
  return Boolean(row?.name);
}

async function readBackupSnapshot(backupId: string): Promise<BackupSnapshot | null> {
  const paths = getBackupPaths(backupId);
  if (!fs.existsSync(paths.baseDir)) {
    return null;
  }

  if (fs.existsSync(paths.metaPath)) {
    try {
      const parsed = JSON.parse(await fs.promises.readFile(paths.metaPath, "utf8")) as BackupSnapshot;
      if (parsed?.id && Number.isFinite(parsed.createdAt)) {
        return {
          id: String(parsed.id),
          createdAt: Number(parsed.createdAt),
          recordCount: Math.max(0, Number(parsed.recordCount) || 0),
          audioCount: Math.max(0, Number(parsed.audioCount) || 0),
        };
      }
    } catch {
      // fallback to directory stat below
    }
  }

  const stat = await fs.promises.stat(paths.baseDir);
  return {
    id: backupId,
    createdAt: stat.mtimeMs,
    recordCount: 0,
    audioCount: 0,
  };
}

async function listBackupSnapshots(): Promise<BackupSnapshot[]> {
  const entries = await fs.promises.readdir(BACKUP_DIR, { withFileTypes: true });
  const snapshots: BackupSnapshot[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const snapshot = await readBackupSnapshot(entry.name);
    if (snapshot) {
      snapshots.push(snapshot);
    }
  }

  snapshots.sort((a, b) => b.createdAt - a.createdAt);
  return snapshots;
}

function hasRunningJobs(): boolean {
  for (const job of jobs.values()) {
    if (job.status === "queued" || job.status === "processing") {
      return true;
    }
  }
  const row = db
    .prepare(`SELECT id FROM transcription_jobs WHERE status IN ('queued', 'processing') LIMIT 1`)
    .get() as { id?: string } | undefined;
  return Boolean(row?.id);
}

async function createBackupSnapshot(): Promise<BackupSnapshot> {
  const id = `backup-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const paths = getBackupPaths(id);
  const rows = listRecordRows();

  await fs.promises.mkdir(paths.baseDir, { recursive: true });
  await fs.promises.mkdir(paths.audioDir, { recursive: true });

  db.pragma("wal_checkpoint(TRUNCATE)");
  await fs.promises.copyFile(DB_PATH, paths.dbPath);

  let audioCount = 0;
  for (const row of rows) {
    if (!fs.existsSync(row.audio_path)) continue;
    const fileName = path.basename(row.audio_path);
    await fs.promises.copyFile(row.audio_path, path.join(paths.audioDir, fileName));
    audioCount += 1;
  }

  const snapshot: BackupSnapshot = {
    id,
    createdAt: Date.now(),
    recordCount: rows.length,
    audioCount,
  };

  await fs.promises.writeFile(paths.metaPath, JSON.stringify(snapshot, null, 2), "utf8");
  return snapshot;
}

async function restoreBackupSnapshot(backupId: string): Promise<RestoreResult> {
  if (hasRunningJobs()) {
    throw new Error("Cannot restore backup while transcription jobs are running.");
  }

  const paths = getBackupPaths(backupId);
  if (!fs.existsSync(paths.dbPath)) {
    throw new Error("Backup database file does not exist.");
  }
  if (!fs.existsSync(paths.audioDir)) {
    throw new Error("Backup audio directory does not exist.");
  }

  const backupDb = new BetterSqlite3(paths.dbPath, { readonly: true });
  const backupRows = backupDb
    .prepare(
      `SELECT id, name, size, mime_type, audio_path, subtitles_json, created_at, updated_at
       FROM records
       ORDER BY created_at DESC`
    )
    .all() as RecordRow[];
  const backupVersionRows = tableExists(backupDb, "subtitle_versions")
    ? (backupDb
        .prepare(
          `SELECT id, record_id, source, note, subtitles_json, segment_count, created_at
           FROM subtitle_versions`
        )
        .all() as SubtitleVersionRow[])
    : [];
  backupDb.close();

  await fs.promises.mkdir(AUDIO_DIR, { recursive: true });
  const requiredFiles = new Set<string>();
  let restoredAudios = 0;

  for (const row of backupRows) {
    const fileName = path.basename(row.audio_path);
    const source = path.join(paths.audioDir, fileName);
    if (!fs.existsSync(source)) {
      throw new Error(`Backup audio missing: ${fileName}`);
    }

    const destination = path.join(AUDIO_DIR, fileName);
    await fs.promises.copyFile(source, destination);
    requiredFiles.add(fileName);
    restoredAudios += 1;
  }

  const tx = db.transaction((rows: RecordRow[], versionRows: SubtitleVersionRow[]) => {
    db.prepare(`DELETE FROM transcription_job_logs`).run();
    db.prepare(`DELETE FROM transcription_jobs`).run();
    db.prepare(`DELETE FROM subtitle_versions`).run();
    db.prepare(`DELETE FROM records`).run();
    const stmt = db.prepare(
      `INSERT INTO records (id, name, size, mime_type, audio_path, subtitles_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const row of rows) {
      const fileName = path.basename(row.audio_path);
      stmt.run(
        row.id,
        row.name,
        Number(row.size),
        row.mime_type,
        path.join(AUDIO_DIR, fileName),
        row.subtitles_json,
        Number(row.created_at),
        Number(row.updated_at)
      );
    }

    if (versionRows.length > 0) {
      const recordIds = new Set(rows.map((item) => item.id));
      const versionStmt = db.prepare(
        `INSERT INTO subtitle_versions (id, record_id, source, note, subtitles_json, segment_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      for (const row of versionRows) {
        if (!recordIds.has(row.record_id)) continue;
        versionStmt.run(
          row.id,
          row.record_id,
          row.source,
          row.note,
          row.subtitles_json,
          Number(row.segment_count) || 0,
          Number(row.created_at)
        );
      }
    }
  });
  tx(backupRows, backupVersionRows);

  const currentAudioFiles = await fs.promises.readdir(AUDIO_DIR);
  await Promise.all(
    currentAudioFiles.map(async (fileName) => {
      if (!requiredFiles.has(fileName)) {
        await fs.promises.rm(path.join(AUDIO_DIR, fileName), { force: true });
      }
    })
  );

  return {
    backupId,
    restoredRecords: backupRows.length,
    restoredAudios,
  };
}

function buildDownloadFileName(baseName: string, ext: string): string {
  const safeBase = baseName.replace(/[\\/:*?"<>|]+/g, "_").trim() || "subtitles";
  return `${safeBase}${ext}`;
}

function toSrtTimestamp(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(totalMs / 3600000);
  const minutes = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

function subtitlesToSrt(subtitles: Subtitle[]): string {
  return subtitles
    .map((subtitle, index) => {
      const start = toSrtTimestamp(subtitle.start);
      const end = toSrtTimestamp(subtitle.end);
      return `${index + 1}\n${start} --> ${end}\n${subtitle.text}`;
    })
    .join("\n\n");
}

function buildContentDisposition(fileName: string): string {
  const ext = path.extname(fileName) || ".txt";
  const asciiBase = path
    .basename(fileName, ext)
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const ascii = `${asciiBase || "subtitles"}${ext}`;
  const utf8 = encodeURIComponent(fileName);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

function normalizeJobStatus(raw: unknown): JobStatus {
  const value = String(raw ?? "").trim().toLowerCase();
  if (value === "queued" || value === "processing" || value === "completed" || value === "failed" || value === "cancelled") {
    return value;
  }
  return "failed";
}

function normalizeJobSource(raw: unknown): TranscriptionJobSource {
  return String(raw ?? "").trim().toLowerCase() === "chunks" ? "chunks" : "record";
}

function normalizeCheckpointStage(raw: unknown): JobCheckpointStage {
  const value = String(raw ?? "").trim().toLowerCase();
  if (value === "transcribed") return "transcribed";
  if (value === "post-correction") return "post-correction";
  return "initial";
}

function parseOptionalSubtitles(raw: string | null | undefined): Subtitle[] | undefined {
  if (!raw || !raw.trim()) return undefined;
  try {
    return normalizeSubtitles(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function serializeOptionalSubtitles(subtitles: Subtitle[] | undefined): string | null {
  if (!Array.isArray(subtitles)) return null;
  return JSON.stringify(normalizeSubtitles(subtitles));
}

function listPersistedJobLogs(jobId: string, limit = JOB_LOG_RETENTION): TranscriptionJobLogEntry[] {
  const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)));
  const rows = db
    .prepare(
      `SELECT id, job_id, timestamp, message, progress
       FROM (
         SELECT id, job_id, timestamp, message, progress
         FROM transcription_job_logs
         WHERE job_id = ?
         ORDER BY timestamp DESC, id DESC
         LIMIT ?
       )
       ORDER BY timestamp ASC, id ASC`
    )
    .all(jobId, safeLimit) as TranscriptionJobLogRow[];

  return rows.map((row) => ({
    id: row.id,
    timestamp: Number(row.timestamp) || Date.now(),
    message: String(row.message ?? ""),
    progress: Math.max(0, Math.min(100, Math.round(Number(row.progress) || 0))),
  }));
}

function toTranscriptionJob(row: TranscriptionJobRow): TranscriptionJob {
  const logs = listPersistedJobLogs(row.id);
  return {
    id: row.id,
    source: normalizeJobSource(row.source),
    fileName: String(row.file_name ?? ""),
    mimeType: String(row.mime_type ?? "audio/mpeg"),
    fileId: row.file_id ? String(row.file_id) : undefined,
    totalChunks: Number.isInteger(Number(row.total_chunks)) ? Number(row.total_chunks) : undefined,
    recordId: row.record_id ? String(row.record_id) : undefined,
    status: normalizeJobStatus(row.status),
    progress: Math.max(0, Math.min(100, Math.round(Number(row.progress) || 0))),
    message: String(row.message ?? ""),
    logs,
    createdAt: Number(row.created_at) || Date.now(),
    updatedAt: Number(row.updated_at) || Date.now(),
    startedAt: Number.isFinite(Number(row.started_at)) ? Number(row.started_at) : undefined,
    finishedAt: Number.isFinite(Number(row.finished_at)) ? Number(row.finished_at) : undefined,
    engine: row.engine ? String(row.engine) : undefined,
    result: parseOptionalSubtitles(row.result_json),
    error: row.error ? String(row.error) : undefined,
    inputFilePath: row.input_file_path ? String(row.input_file_path) : undefined,
    shouldCleanupInputFile: Number(row.should_cleanup_input_file) === 1,
    cancelRequested: Number(row.cancel_requested) === 1,
    checkpointStage: normalizeCheckpointStage(row.checkpoint_stage),
    checkpointSubtitles: parseOptionalSubtitles(row.checkpoint_subtitles_json),
    checkpointOffset: Math.max(0, Number(row.checkpoint_offset) || 0),
  };
}

function getPersistedJobRow(jobId: string): TranscriptionJobRow | null {
  const row = db
    .prepare(
      `SELECT id, source, file_name, mime_type, file_id, total_chunks, record_id, status, progress, message,
              engine, error, cancel_requested, input_file_path, should_cleanup_input_file,
              checkpoint_stage, checkpoint_subtitles_json, checkpoint_offset, result_json,
              created_at, updated_at, started_at, finished_at
       FROM transcription_jobs
       WHERE id = ?`
    )
    .get(jobId) as TranscriptionJobRow | undefined;

  return row ?? null;
}

function getPersistedJob(jobId: string): TranscriptionJob | null {
  const row = getPersistedJobRow(jobId);
  if (!row) return null;
  return toTranscriptionJob(row);
}

function listRecoverableJobs(): TranscriptionJob[] {
  const rows = db
    .prepare(
      `SELECT id, source, file_name, mime_type, file_id, total_chunks, record_id, status, progress, message,
              engine, error, cancel_requested, input_file_path, should_cleanup_input_file,
              checkpoint_stage, checkpoint_subtitles_json, checkpoint_offset, result_json,
              created_at, updated_at, started_at, finished_at
       FROM transcription_jobs
       WHERE status IN ('queued', 'processing')
       ORDER BY created_at ASC`
    )
    .all() as TranscriptionJobRow[];

  return rows.map(toTranscriptionJob);
}

function upsertPersistedJob(job: TranscriptionJob) {
  db.prepare(
    `INSERT INTO transcription_jobs (
       id, source, file_name, mime_type, file_id, total_chunks, record_id, status, progress, message,
       engine, error, cancel_requested, input_file_path, should_cleanup_input_file,
       checkpoint_stage, checkpoint_subtitles_json, checkpoint_offset, result_json,
       created_at, updated_at, started_at, finished_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       source = excluded.source,
       file_name = excluded.file_name,
       mime_type = excluded.mime_type,
       file_id = excluded.file_id,
       total_chunks = excluded.total_chunks,
       record_id = excluded.record_id,
       status = excluded.status,
       progress = excluded.progress,
       message = excluded.message,
       engine = excluded.engine,
       error = excluded.error,
       cancel_requested = excluded.cancel_requested,
       input_file_path = excluded.input_file_path,
       should_cleanup_input_file = excluded.should_cleanup_input_file,
       checkpoint_stage = excluded.checkpoint_stage,
       checkpoint_subtitles_json = excluded.checkpoint_subtitles_json,
       checkpoint_offset = excluded.checkpoint_offset,
       result_json = excluded.result_json,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at,
       started_at = excluded.started_at,
       finished_at = excluded.finished_at`
  ).run(
    job.id,
    job.source,
    job.fileName,
    job.mimeType,
    job.fileId ?? null,
    Number.isInteger(job.totalChunks) ? job.totalChunks : null,
    job.recordId ?? null,
    job.status,
    Math.max(0, Math.min(100, Math.round(job.progress))),
    job.message,
    job.engine ?? null,
    job.error ?? null,
    job.cancelRequested ? 1 : 0,
    job.inputFilePath ?? null,
    job.shouldCleanupInputFile ? 1 : 0,
    job.checkpointStage,
    serializeOptionalSubtitles(job.checkpointSubtitles),
    Math.max(0, Number(job.checkpointOffset) || 0),
    serializeOptionalSubtitles(job.result),
    job.createdAt,
    job.updatedAt,
    Number.isFinite(Number(job.startedAt)) ? Number(job.startedAt) : null,
    Number.isFinite(Number(job.finishedAt)) ? Number(job.finishedAt) : null
  );
}

function persistJobLogEntry(job: TranscriptionJob, entry: TranscriptionJobLogEntry) {
  db.prepare(
    `INSERT OR IGNORE INTO transcription_job_logs (id, job_id, record_id, timestamp, message, progress)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    entry.id,
    job.id,
    job.recordId ?? null,
    entry.timestamp,
    entry.message,
    Math.max(0, Math.min(100, Math.round(entry.progress)))
  );
}

function persistJobLogs(job: TranscriptionJob, entries: TranscriptionJobLogEntry[]) {
  if (entries.length === 0) return;
  const tx = db.transaction((logs: TranscriptionJobLogEntry[]) => {
    for (const entry of logs) {
      persistJobLogEntry(job, entry);
    }
  });
  tx(entries);
}

function deletePersistedJob(jobId: string) {
  db.prepare(`DELETE FROM transcription_job_logs WHERE job_id = ?`).run(jobId);
  db.prepare(`DELETE FROM transcription_jobs WHERE id = ?`).run(jobId);
}

function createJobLogEntry(message: string, progress: number, timestamp = Date.now()): TranscriptionJobLogEntry {
  return {
    id: randomUUID(),
    timestamp,
    message,
    progress: Math.max(0, Math.min(100, Math.round(progress))),
  };
}

function updateJob(jobId: string, patch: Partial<TranscriptionJob>) {
  const current = jobs.get(jobId);
  if (!current) return;

  const nextProgress =
    typeof patch.progress === "number"
      ? Math.min(100, Math.max(current.progress, patch.progress))
      : current.progress;
  const nextMessage = typeof patch.message === "string" ? patch.message : current.message;
  let nextLogs = current.logs;
  const normalizedMessage = nextMessage.trim();
  const shouldAppendLog =
    normalizedMessage.length > 0 &&
    (typeof patch.message === "string" || typeof patch.progress === "number" || typeof patch.status === "string");

  if (shouldAppendLog) {
    const roundedProgress = Math.max(0, Math.min(100, Math.round(nextProgress)));
    const last = current.logs[current.logs.length - 1];
    const duplicated = last && last.message === normalizedMessage && last.progress === roundedProgress;
    if (!duplicated) {
      const merged = [...current.logs, createJobLogEntry(normalizedMessage, roundedProgress)];
      nextLogs =
        merged.length <= JOB_LOG_RETENTION ? merged : merged.slice(merged.length - JOB_LOG_RETENTION);
    }
  }

  const nextJob: TranscriptionJob = {
    ...current,
    ...patch,
    progress: nextProgress,
    message: nextMessage,
    logs: nextLogs,
    updatedAt: Date.now(),
    checkpointStage: patch.checkpointStage ?? current.checkpointStage,
    checkpointSubtitles:
      patch.checkpointSubtitles === undefined ? current.checkpointSubtitles : patch.checkpointSubtitles,
    checkpointOffset:
      typeof patch.checkpointOffset === "number" ? Math.max(0, patch.checkpointOffset) : current.checkpointOffset,
  };

  jobs.set(jobId, nextJob);

  const appendedLog = nextLogs.length > current.logs.length ? nextLogs[nextLogs.length - 1] : null;
  try {
    if (appendedLog) {
      persistJobLogEntry(nextJob, appendedLog);
    }
    upsertPersistedJob(nextJob);
  } catch (error) {
    console.error("Failed to persist transcription job update:", getErrorText(error));
  }
}

async function cleanupJobFile(job: TranscriptionJob | undefined) {
  if (!job?.inputFilePath || !job.shouldCleanupInputFile) {
    return;
  }
  await fs.promises.rm(job.inputFilePath, { force: true }).catch(() => undefined);
}

function scheduleJobCleanup(jobId: string) {
  const existing = jobCleanupTimers.get(jobId);
  if (existing) {
    clearTimeout(existing);
  }

  const timer = setTimeout(() => {
    const job = jobs.get(jobId);
    void cleanupJobFile(job);
    clearJobRuntime(jobId);
    jobs.delete(jobId);
    jobCleanupTimers.delete(jobId);
  }, JOB_RETENTION_MS);

  jobCleanupTimers.set(jobId, timer);
}

function toPublicJob(job: TranscriptionJob) {
  return {
    id: job.id,
    source: job.source,
    recordId: job.recordId,
    fileId: job.fileId,
    fileName: job.fileName,
    status: job.status,
    progress: job.progress,
    message: job.message,
    logs: job.logs,
    cancelRequested: Boolean(job.cancelRequested),
    engine: job.engine,
    error: job.error,
    result: job.status === "completed" ? job.result ?? [] : undefined,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  };
}

function createJob(params: {
  source: TranscriptionJobSource;
  fileName: string;
  mimeType: string;
  fileId?: string;
  totalChunks?: number;
  recordId?: string;
  inputFilePath?: string;
  shouldCleanupInputFile?: boolean;
}): TranscriptionJob {
  const now = Date.now();
  return {
    id: randomUUID(),
    source: params.source,
    fileName: params.fileName,
    mimeType: params.mimeType,
    fileId: params.fileId,
    totalChunks: params.totalChunks,
    recordId: params.recordId,
    inputFilePath: params.inputFilePath,
    shouldCleanupInputFile: params.shouldCleanupInputFile,
    status: "queued",
    progress: 0,
    message: "Job queued.",
    logs: [createJobLogEntry("Job queued.", 0, now)],
    createdAt: now,
    updatedAt: now,
    checkpointStage: "initial",
    checkpointSubtitles: undefined,
    checkpointOffset: 0,
  };
}

function registerJob(job: TranscriptionJob, options?: { persistSnapshot?: boolean; persistExistingLogs?: boolean }) {
  jobs.set(job.id, job);
  try {
    if (options?.persistSnapshot !== false) {
      upsertPersistedJob(job);
    }
    if (options?.persistExistingLogs) {
      persistJobLogs(job, job.logs);
    }
  } catch (error) {
    console.error("Failed to persist transcription job:", getErrorText(error));
  }
}

async function reassembleChunks(job: TranscriptionJob): Promise<string> {
  assertJobNotCancelled(job.id);
  if (!job.fileId || !job.totalChunks || job.totalChunks <= 0) {
    throw new Error("Invalid chunk job metadata.");
  }

  const chunkDir = path.join(TEMP_UPLOAD_DIR, job.fileId);
  const finalFilePath = path.join(TEMP_UPLOAD_DIR, `${job.id}.media`);

  if (!fs.existsSync(chunkDir)) {
    throw new Error("Chunk directory not found. Please re-upload the file.");
  }

  const writeStream = fs.createWriteStream(finalFilePath);

  for (let i = 0; i < job.totalChunks; i++) {
    assertJobNotCancelled(job.id);
    const chunkPath = path.join(chunkDir, i.toString());
    if (!fs.existsSync(chunkPath)) {
      throw new Error(`Missing chunk ${i}. Please upload again.`);
    }

    const data = await fs.promises.readFile(chunkPath);
    if (!writeStream.write(data)) {
      await once(writeStream, "drain");
    }
    await fs.promises.unlink(chunkPath);

    const progress = 3 + Math.floor(((i + 1) / job.totalChunks) * 12);
    updateJob(job.id, {
      progress,
      message: `Merging audio chunks (${i + 1}/${job.totalChunks})...`,
    });
  }

  writeStream.end();
  await once(writeStream, "finish");
  await fs.promises.rm(chunkDir, { recursive: true, force: true });

  return finalFilePath;
}

async function resolveJobInput(job: TranscriptionJob): Promise<{ inputFilePath: string; shouldCleanup: boolean }> {
  if (job.inputFilePath && fs.existsSync(job.inputFilePath)) {
    return {
      inputFilePath: job.inputFilePath,
      shouldCleanup: Boolean(job.shouldCleanupInputFile),
    };
  }

  if (job.source === "record") {
    if (!job.inputFilePath || !fs.existsSync(job.inputFilePath)) {
      throw new Error("Audio record file is missing.");
    }
    return { inputFilePath: job.inputFilePath, shouldCleanup: false };
  }

  const filePath = await reassembleChunks(job);
  return { inputFilePath: filePath, shouldCleanup: true };
}

async function transcribeWithGemini(
  job: TranscriptionJob,
  inputPath: string,
  runtimeConfig: RuntimeConfig,
  abortSignal: AbortSignal
): Promise<Subtitle[]> {
  if (!runtimeConfig.geminiApiKey) {
    throw new Error("Gemini API key is not configured.");
  }
  assertJobNotCancelled(job.id);

  updateJob(job.id, {
    engine: "gemini",
    progress: Math.max(job.progress, 25),
    message: "Uploading audio to Gemini...",
  });

  const ai = new GoogleGenAI({ apiKey: runtimeConfig.geminiApiKey });

  const uploadResult = await withRetries("files.upload", () =>
    ai.files.upload({
      file: inputPath,
      config: {
        mimeType: job.mimeType || "audio/mpeg",
        abortSignal,
      },
    })
  );
  assertJobNotCancelled(job.id);

  updateJob(job.id, {
    progress: Math.max(job.progress, 50),
    message: "Generating subtitles with Gemini...",
  });

  const modelCandidates = runtimeConfig.geminiModelCandidates;
  let responseText: string | undefined;
  let lastError: unknown;

  for (const model of modelCandidates) {
    assertJobNotCancelled(job.id);
    try {
      const response = await withRetries(`generateContent(${model})`, () =>
        ai.models.generateContent({
          model,
          contents: [
            {
              fileData: {
                fileUri: uploadResult.uri,
                mimeType: uploadResult.mimeType,
              },
            },
            "Transcribe this audio file and return a JSON array. Each item must have 'start' (seconds, float), 'end' (seconds, float), and 'text'. Break into short phrases/sentences around 3-7 seconds. Keep timestamps accurate. If the spoken language is Chinese, output text in Simplified Chinese.",
          ],
          config: {
            abortSignal,
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  start: { type: Type.NUMBER, description: "Start time in seconds" },
                  end: { type: Type.NUMBER, description: "End time in seconds" },
                  text: { type: Type.STRING, description: "Transcribed text" },
                },
                required: ["start", "end", "text"],
              },
            },
          },
        })
      );

      responseText = response.text;
      assertJobNotCancelled(job.id);
      updateJob(job.id, {
        progress: Math.max(job.progress, 92),
        message: `Gemini transcription completed with ${model}.`,
      });
      break;
    } catch (error) {
      lastError = error;
      if (!shouldTryNextModel(error)) {
        throw error;
      }
      console.warn(`Model ${model} unavailable, trying next model...`, getErrorText(error));
    }
  }

  if (!responseText) {
    throw lastError ?? new Error("No available Gemini model for transcription.");
  }

  const parsed = JSON.parse(responseText);
  return normalizeSubtitles(parsed);
}

async function transcribeWithOpenAiCompatible(
  job: TranscriptionJob,
  inputPath: string,
  runtimeConfig: RuntimeConfig,
  abortSignal: AbortSignal
): Promise<Subtitle[]> {
  if (!runtimeConfig.openAiCompatApiKey) {
    throw new Error("OpenAI-compatible API key is not configured.");
  }
  assertJobNotCancelled(job.id);

  updateJob(job.id, {
    engine: "openai-compatible",
    progress: Math.max(job.progress, 25),
    message: "Uploading audio to OpenAI-compatible API...",
  });

  const models = runtimeConfig.openAiCompatTranscribeModelCandidates;
  const fileBuffer = await fs.promises.readFile(inputPath);
  const mimeType = job.mimeType || "audio/mpeg";
  const fileName = decodePotentialMojibakeName(job.fileName).trim() || path.basename(inputPath) || "audio.m4a";
  const language = runtimeConfig.fasterWhisperLanguage?.trim();

  let parsedPayload: unknown;
  let usedModel: string | null = null;
  let lastError: unknown;

  for (const model of models) {
    assertJobNotCancelled(job.id);
    try {
      updateJob(job.id, {
        engine: "openai-compatible",
        progress: Math.max(job.progress, 55),
        message: "Generating subtitles with OpenAI-compatible API...",
      });

      const response = await withRetries(`audio.transcriptions(${model})`, async () => {
        const formData = new FormData();
        formData.append("model", model);
        formData.append("response_format", "verbose_json");
        if (language && language.toLowerCase() !== "auto") {
          formData.append("language", language);
        }

        const audioBlob = new Blob([fileBuffer], { type: mimeType });
        formData.append("file", audioBlob, fileName);

        const res = await fetch(`${runtimeConfig.openAiCompatBaseUrl}/audio/transcriptions`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${runtimeConfig.openAiCompatApiKey}`,
          },
          body: formData,
          signal: abortSignal,
        });

        if (!res.ok) {
          throw new Error(await extractHttpResponseError(res));
        }
        return res;
      });

      parsedPayload = await response.json();
      usedModel = model;
      break;
    } catch (error) {
      lastError = error;
      if (!shouldTryNextModel(error)) {
        throw error;
      }
      console.warn(`OpenAI-compatible model ${model} unavailable, trying next model...`, getErrorText(error));
    }
  }

  if (!parsedPayload || !usedModel) {
    throw lastError ?? new Error("No available OpenAI-compatible model for transcription.");
  }

  const subtitles = normalizeOpenAiTranscriptionPayload(parsedPayload);
  updateJob(job.id, {
    engine: "openai-compatible",
    progress: Math.max(job.progress, 92),
    message: `OpenAI-compatible transcription completed with ${usedModel}.`,
  });

  return subtitles;
}

async function postCorrectWithGeminiBatch(
  ai: GoogleGenAI,
  model: string,
  batch: Subtitle[],
  domainHint: string,
  abortSignal: AbortSignal
): Promise<Subtitle[]> {
  const response = await withRetries(`postCorrection(${model})`, () =>
    ai.models.generateContent({
      model,
      contents: [
        `You are an expert Chinese subtitle proofreader.\nTask: Correct ASR errors in the subtitle text only.\nRules:\n1) Keep item count and order exactly unchanged.\n2) Keep timestamps (start/end) unchanged.\n3) Do not invent content not present in the audio.\n4) Output Simplified Chinese.\n5) Prioritize correction of homophone errors in technical terms when context indicates them.\n6) Return ONLY a JSON array with objects {start, end, text}.`,
        domainHint ? `Domain hints: ${domainHint}` : "",
        JSON.stringify(batch),
      ].filter(Boolean),
      config: {
        abortSignal,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              start: { type: Type.NUMBER },
              end: { type: Type.NUMBER },
              text: { type: Type.STRING },
            },
            required: ["start", "end", "text"],
          },
        },
      },
    })
  );

  if (!response.text) {
    throw new Error("Post-correction model returned empty response.");
  }

  const parsed = JSON.parse(response.text);
  return mergeCorrectedBatch(batch, parsed);
}

async function postCorrectWithOpenAiCompatibleBatch(
  runtimeConfig: RuntimeConfig,
  model: string,
  batch: Subtitle[],
  domainHint: string,
  abortSignal: AbortSignal
): Promise<Subtitle[]> {
  const payload = {
    model,
    temperature: 0.1,
    messages: [
      {
        role: "system",
        content:
          "You are an expert Chinese subtitle proofreader. Keep subtitle count/order unchanged, keep timestamps unchanged, do not invent content, output Simplified Chinese, and return ONLY a JSON array with objects {start,end,text}.",
      },
      {
        role: "user",
        content: [
          domainHint ? `Domain hints: ${domainHint}` : "",
          "Correct the ASR errors in this JSON array while preserving start/end:",
          JSON.stringify(batch),
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ],
  };

  const response = await withRetries(`postCorrection(${model})`, async () => {
    const res = await fetch(`${runtimeConfig.openAiCompatBaseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${runtimeConfig.openAiCompatApiKey}`,
      },
      body: JSON.stringify(payload),
      signal: abortSignal,
    });

    if (!res.ok) {
      throw new Error(await extractHttpResponseError(res));
    }

    return res;
  });

  const raw = await response.json();
  const content = toStringContent((raw as any)?.choices?.[0]?.message?.content).trim();
  if (!content) {
    throw new Error("OpenAI-compatible post-correction returned empty response.");
  }

  const jsonArrayText = extractFirstJsonArray(content);
  if (!jsonArrayText) {
    throw new Error("OpenAI-compatible post-correction did not return a JSON array.");
  }

  const parsed = JSON.parse(jsonArrayText);
  return mergeCorrectedBatch(batch, parsed);
}

async function postCorrectSubtitles(
  job: TranscriptionJob,
  subtitles: Subtitle[],
  runtimeConfig: RuntimeConfig,
  abortSignal: AbortSignal
): Promise<Subtitle[]> {
  if (!runtimeConfig.enableLlmPostCorrection) {
    return subtitles;
  }
  if (subtitles.length === 0) {
    return subtitles;
  }

  const provider = getPostCorrectionProvider(runtimeConfig);
  if (provider === "gemini" && !runtimeConfig.geminiApiKey) {
    return subtitles;
  }
  if (provider === "openai-compatible" && !runtimeConfig.openAiCompatApiKey) {
    return subtitles;
  }

  updateJob(job.id, {
    progress: Math.max(job.progress, 90),
    message: "Running LLM post-correction...",
  });

  const ai = provider === "gemini" ? new GoogleGenAI({ apiKey: runtimeConfig.geminiApiKey }) : null;
  const models =
    provider === "gemini"
      ? runtimeConfig.postCorrectionModelCandidates
      : runtimeConfig.openAiCompatPostCorrectionModelCandidates;
  const batchSize = runtimeConfig.postCorrectionBatchSize;
  const domainHint = runtimeConfig.transcribeDomainHint;
  let working = [...subtitles];
  const total = subtitles.length;
  let offset = 0;

  const latestJob = jobs.get(job.id);
  if (
    latestJob?.checkpointStage === "post-correction" &&
    Array.isArray(latestJob.checkpointSubtitles) &&
    latestJob.checkpointSubtitles.length === total
  ) {
    working = [...latestJob.checkpointSubtitles];
    offset = Math.max(0, Math.min(total, Math.floor(latestJob.checkpointOffset || 0)));
    if (offset > 0) {
      updateJob(job.id, {
        progress: Math.max(latestJob.progress, 90),
        message: `Resuming post-correction from ${offset}/${total}...`,
      });
    }
  }

  while (offset < total) {
    assertJobNotCancelled(job.id);
    const batch = working.slice(offset, offset + batchSize);
    let batchCorrected: Subtitle[] | null = null;
    let lastError: unknown;

    for (const model of models) {
      assertJobNotCancelled(job.id);
      try {
        batchCorrected =
          provider === "gemini" && ai
            ? await postCorrectWithGeminiBatch(ai, model, batch, domainHint, abortSignal)
            : await postCorrectWithOpenAiCompatibleBatch(runtimeConfig, model, batch, domainHint, abortSignal);
        break;
      } catch (error) {
        lastError = error;
        if (!shouldTryNextModel(error)) {
          throw error;
        }
        console.warn(
          `Post-correction model ${model} unavailable for ${provider}, trying next model...`,
          getErrorText(error)
        );
      }
    }

    if (!batchCorrected) {
      throw lastError ?? new Error("No available model for post-correction.");
    }

    for (let i = 0; i < batchCorrected.length; i += 1) {
      working[offset + i] = batchCorrected[i];
    }
    offset += batch.length;
    const ratio = offset / total;
    const progress = 90 + Math.floor(ratio * 9);
    updateJob(job.id, {
      progress,
      message: `Post-correcting subtitles (${offset}/${total})...`,
      checkpointStage: "post-correction",
      checkpointSubtitles: working,
      checkpointOffset: offset,
    });
  }

  return working;
}

async function transcribeWithFasterWhisper(
  job: TranscriptionJob,
  inputPath: string,
  runtimeConfig: RuntimeConfig,
  abortSignal: AbortSignal
): Promise<Subtitle[]> {
  if (!fs.existsSync(WHISPER_WORKER_PATH)) {
    throw new Error(`Whisper worker script not found: ${WHISPER_WORKER_PATH}`);
  }
  assertJobNotCancelled(job.id);

  const outputPath = path.join(TEMP_UPLOAD_DIR, `${job.id}.subtitles.json`);
  const model = runtimeConfig.fasterWhisperModel;
  const device = runtimeConfig.fasterWhisperDevice;
  const computeType = runtimeConfig.fasterWhisperComputeType;
  const batchSize = runtimeConfig.fasterWhisperBatchSize;
  const language = runtimeConfig.fasterWhisperLanguage;
  const beamSize = runtimeConfig.fasterWhisperBeamSize;
  const conditionOnPreviousText = runtimeConfig.fasterWhisperConditionOnPreviousText;
  const toSimplified = runtimeConfig.fasterWhisperToSimplified;
  const hotwords = runtimeConfig.fasterWhisperHotwords;
  const initialPrompt = runtimeConfig.fasterWhisperInitialPrompt;

  updateJob(job.id, {
    engine: "faster-whisper",
    progress: Math.max(job.progress, 20),
    message: `Starting local transcription (${model})...`,
  });

  const args = [
    WHISPER_WORKER_PATH,
    "--input",
    inputPath,
    "--output",
    outputPath,
    "--model",
    model,
    "--device",
    device,
    "--compute-type",
    computeType,
    "--batch-size",
    String(batchSize),
    "--beam-size",
    String(beamSize),
    "--condition-on-previous-text",
    conditionOnPreviousText ? "true" : "false",
    "--to-simplified",
    toSimplified ? "true" : "false",
  ];

  if (language && language !== "auto") {
    args.push("--language", language);
  }

  if (initialPrompt.trim()) {
    args.push("--initial-prompt", initialPrompt);
  }

  if (hotwords) {
    args.push("--hotwords", hotwords);
  }

  const subtitles = await new Promise<Subtitle[]>((resolve, reject) => {
    const child = spawn(PYTHON_BIN, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });
    setJobChildProcess(job.id, child);

    let stderrBuffer = "";
    let settled = false;

    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      abortSignal.removeEventListener("abort", onAbort);
      fn();
    };

    const onAbort = () => {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
      }
    };

    if (abortSignal.aborted) {
      onAbort();
    } else {
      abortSignal.addEventListener("abort", onAbort);
    }

    const stdoutReader = createInterface({ input: child.stdout });
    stdoutReader.on("line", (line) => {
      const content = line.trim();
      if (!content) return;

      try {
        const event = JSON.parse(content);
        if (event?.type === "progress") {
          const progress = Number(event.progress);
          const message = String(event.message ?? "Transcribing audio...");
          if (Number.isFinite(progress)) {
            updateJob(job.id, {
              progress: Math.max(job.progress, Math.min(99, progress)),
              message,
              engine: "faster-whisper",
            });
          } else {
            updateJob(job.id, { message, engine: "faster-whisper" });
          }
        }
      } catch {
        console.log("[faster-whisper]", content);
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderrBuffer += chunk.toString();
    });

    child.on("error", (error) => {
      settle(() => {
        if (abortSignal.aborted) {
          reject(new JobCancelledError("Transcription was cancelled."));
          return;
        }
        reject(new Error(`Failed to start faster-whisper worker: ${getErrorText(error)}`));
      });
    });

    child.on("close", async (code) => {
      stdoutReader.close();
      if (abortSignal.aborted) {
        settle(() => reject(new JobCancelledError("Transcription was cancelled.")));
        return;
      }
      if (code !== 0) {
        settle(() =>
          reject(
            new Error(`faster-whisper exited with code ${code}. ${stderrBuffer.trim() || "No stderr output."}`)
          )
        );
        return;
      }

      try {
        const raw = await fs.promises.readFile(outputPath, "utf8");
        const parsed = JSON.parse(raw);
        const normalized = normalizeSubtitles(parsed);
        await fs.promises.rm(outputPath, { force: true });
        settle(() => resolve(normalized));
      } catch (error) {
        settle(() => reject(new Error(`Failed to parse faster-whisper output: ${getErrorText(error)}`)));
      }
    });
  });
  assertJobNotCancelled(job.id);

  updateJob(job.id, {
    progress: Math.max(job.progress, 97),
    message: "Local transcription completed.",
    engine: "faster-whisper",
  });

  return subtitles;
}

async function runTranscriptionJob(jobId: string) {
  const initialJob = jobs.get(jobId);
  if (!initialJob) return;
  const runtime = registerJobRuntime(initialJob.id);
  const isResumedRun = Boolean(initialJob.startedAt);

  updateJob(initialJob.id, {
    status: "processing",
    startedAt: initialJob.startedAt ?? Date.now(),
    progress: Math.max(1, initialJob.progress),
    message: isResumedRun ? "Resuming interrupted job..." : "Job started...",
  });

  try {
    assertJobNotCancelled(initialJob.id);
    const jobBeforeInput = jobs.get(initialJob.id);
    if (!jobBeforeInput) {
      throw new Error("Transcription job no longer exists.");
    }
    const { inputFilePath, shouldCleanup } = await resolveJobInput(jobBeforeInput);
    assertJobNotCancelled(initialJob.id);
    const progressBeforeInput = jobs.get(initialJob.id)?.progress ?? 0;
    updateJob(initialJob.id, {
      inputFilePath,
      shouldCleanupInputFile: shouldCleanup,
      progress: Math.max(progressBeforeInput, 16),
      message:
        jobBeforeInput.inputFilePath && jobBeforeInput.inputFilePath === inputFilePath
          ? "Resuming from prepared audio..."
          : "Audio prepared. Starting transcription...",
    });

    const runtimeConfig = resolveRuntimeConfig();
    const mode = runtimeConfig.transcribeEngine;
    const cloudProvider = getCloudProviderForJob(runtimeConfig);
    let subtitles: Subtitle[] | null = null;
    let subtitlesFromCheckpoint = false;
    let resumedPostCorrectionCheckpoint = false;

    const checkpointJob = jobs.get(initialJob.id);
    if (
      checkpointJob &&
      (checkpointJob.checkpointStage === "transcribed" || checkpointJob.checkpointStage === "post-correction") &&
      Array.isArray(checkpointJob.checkpointSubtitles) &&
      checkpointJob.checkpointSubtitles.length > 0
    ) {
      subtitles = [...checkpointJob.checkpointSubtitles];
      subtitlesFromCheckpoint = true;
      if (checkpointJob.checkpointStage === "post-correction") {
        resumedPostCorrectionCheckpoint = true;
        const safeOffset = Math.max(0, Math.min(subtitles.length, Math.floor(checkpointJob.checkpointOffset || 0)));
        updateJob(initialJob.id, {
          progress: Math.max(checkpointJob.progress, 90),
          message: `Resuming post-correction from ${safeOffset}/${subtitles.length}...`,
        });
      } else {
        updateJob(initialJob.id, {
          progress: Math.max(checkpointJob.progress, 82),
          message: "Resuming from saved transcription checkpoint...",
        });
      }
    }

    if (!subtitles && (mode === "faster-whisper" || mode === "auto")) {
      try {
        const currentJob = jobs.get(initialJob.id);
        if (!currentJob) {
          throw new Error("Transcription job no longer exists.");
        }
        subtitles = await transcribeWithFasterWhisper(
          currentJob,
          inputFilePath,
          runtimeConfig,
          runtime.abortController.signal
        );
      } catch (error) {
        if (isJobCancellationError(error)) {
          throw error;
        }
        console.warn("Local faster-whisper failed:", getErrorText(error));

        if (mode === "faster-whisper") {
          throw error;
        }

        if (cloudProvider === "gemini" && !runtimeConfig.geminiApiKey) {
          throw new Error(`Local transcription failed and Gemini API key is missing. ${getErrorText(error)}`);
        }
        if (cloudProvider === "openai-compatible" && !runtimeConfig.openAiCompatApiKey) {
          throw new Error(
            `Local transcription failed and OpenAI-compatible API key is missing. ${getErrorText(error)}`
          );
        }

        const failedProgress = jobs.get(initialJob.id)?.progress ?? 0;
        updateJob(initialJob.id, {
          progress: Math.max(failedProgress, 30),
          message:
            cloudProvider === "gemini"
              ? "Local engine unavailable, falling back to Gemini..."
              : "Local engine unavailable, falling back to OpenAI-compatible API...",
          engine: cloudProvider,
        });
      }
    }

    if (!subtitles) {
      const currentJob = jobs.get(initialJob.id);
      if (!currentJob) {
        throw new Error("Transcription job no longer exists.");
      }
      subtitles =
        cloudProvider === "gemini"
          ? await transcribeWithGemini(currentJob, inputFilePath, runtimeConfig, runtime.abortController.signal)
          : await transcribeWithOpenAiCompatible(currentJob, inputFilePath, runtimeConfig, runtime.abortController.signal);
    }
    assertJobNotCancelled(initialJob.id);

    if (!subtitlesFromCheckpoint || !resumedPostCorrectionCheckpoint) {
      updateJob(initialJob.id, {
        checkpointStage: "transcribed",
        checkpointSubtitles: subtitles,
        checkpointOffset: 0,
      });
    }

    const currentJobForPostCorrection = jobs.get(initialJob.id) ?? initialJob;
    subtitles = await postCorrectSubtitles(
      currentJobForPostCorrection,
      subtitles,
      runtimeConfig,
      runtime.abortController.signal
    );
    assertJobNotCancelled(initialJob.id);

    const latestJob = jobs.get(initialJob.id);
    if (latestJob?.recordId) {
      persistTranscriptionResult(latestJob.recordId, subtitles, latestJob.engine);
    }

    updateJob(initialJob.id, {
      status: "completed",
      progress: 100,
      message: `Transcription finished (${subtitles.length} segments).`,
      result: subtitles,
      finishedAt: Date.now(),
      checkpointStage: "post-correction",
      checkpointSubtitles: subtitles,
      checkpointOffset: subtitles.length,
    });
  } catch (error) {
    if (isJobCancellationError(error) || jobs.get(initialJob.id)?.cancelRequested) {
      updateJob(initialJob.id, {
        status: "cancelled",
        progress: 100,
        message: "Transcription cancelled.",
        error: undefined,
        finishedAt: Date.now(),
      });
    } else {
      const errorMessage = getErrorText(error);
      updateJob(initialJob.id, {
        status: "failed",
        progress: 100,
        message: "Transcription failed.",
        error: errorMessage,
        finishedAt: Date.now(),
      });
    }
  } finally {
    clearJobRuntime(initialJob.id);
    const latest = jobs.get(initialJob.id);
    await cleanupJobFile(latest);
    scheduleJobCleanup(initialJob.id);
  }
}

function getActiveRecordJob(recordId: string): TranscriptionJob | null {
  for (const job of jobs.values()) {
    if (job.recordId === recordId && (job.status === "queued" || job.status === "processing")) {
      return job;
    }
  }

  const row = db
    .prepare(
      `SELECT id, source, file_name, mime_type, file_id, total_chunks, record_id, status, progress, message,
              engine, error, cancel_requested, input_file_path, should_cleanup_input_file,
              checkpoint_stage, checkpoint_subtitles_json, checkpoint_offset, result_json,
              created_at, updated_at, started_at, finished_at
       FROM transcription_jobs
       WHERE record_id = ? AND status IN ('queued', 'processing')
       ORDER BY updated_at DESC
       LIMIT 1`
    )
    .get(recordId) as TranscriptionJobRow | undefined;

  if (!row) return null;
  const persistedJob = toTranscriptionJob(row);
  if (!jobs.has(persistedJob.id)) {
    registerJob(persistedJob, { persistSnapshot: false, persistExistingLogs: false });
  }
  return jobs.get(persistedJob.id) ?? persistedJob;
}

function recoverInterruptedJobs() {
  const recoverableJobs = listRecoverableJobs();
  if (recoverableJobs.length === 0) {
    return;
  }

  for (const job of recoverableJobs) {
    registerJob(job, { persistSnapshot: false, persistExistingLogs: false });

    if (job.cancelRequested) {
      updateJob(job.id, {
        status: "cancelled",
        progress: 100,
        message: "Transcription cancelled.",
        finishedAt: Date.now(),
      });
      continue;
    }

    updateJob(job.id, {
      status: "queued",
      progress: Math.max(1, job.progress),
      message: "Recovered interrupted job. Resuming...",
    });

    void runTranscriptionJob(job.id);
  }

  console.log(`Recovered ${recoverableJobs.length} interrupted transcription job(s).`);
}

function sendAudioFile(req: express.Request, res: express.Response, row: RecordRow) {
  if (!fs.existsSync(row.audio_path)) {
    return res.status(404).json({ error: "Audio file not found." });
  }

  const stat = fs.statSync(row.audio_path);
  const fileSize = stat.size;
  const range = req.headers.range;

  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Type", row.mime_type || "application/octet-stream");
  res.setHeader("Cache-Control", "no-store");

  if (range) {
    const match = /bytes=(\d*)-(\d*)/.exec(range);
    if (!match) {
      res.status(416).setHeader("Content-Range", `bytes */${fileSize}`).end();
      return;
    }

    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Number(match[2]) : fileSize - 1;

    if (
      Number.isNaN(start) ||
      Number.isNaN(end) ||
      start < 0 ||
      end >= fileSize ||
      start > end
    ) {
      res.status(416).setHeader("Content-Range", `bytes */${fileSize}`).end();
      return;
    }

    const chunkSize = end - start + 1;
    res.status(206);
    res.setHeader("Content-Range", `bytes ${start}-${end}/${fileSize}`);
    res.setHeader("Content-Length", String(chunkSize));
    fs.createReadStream(row.audio_path, { start, end }).pipe(res);
    return;
  }

  res.setHeader("Content-Length", String(fileSize));
  fs.createReadStream(row.audio_path).pipe(res);
}

async function startServer() {
  try {
    recoverInterruptedJobs();
  } catch (error) {
    console.error("Failed to recover interrupted transcription jobs:", getErrorText(error));
  }
  const app = express();

  app.use(express.json({ limit: "20mb" }));

  app.get("/api/system-config/schema", (_req, res) => {
    res.json({ fields: SYSTEM_CONFIG_FIELDS });
  });

  app.get("/api/system-config", (_req, res) => {
    try {
      res.json({ values: getSystemConfigValues() });
    } catch (error: any) {
      console.error("Get system config error:", error);
      res.status(500).json({ error: error?.message ?? "Failed to load system config." });
    }
  });

  app.patch("/api/system-config", (req, res) => {
    try {
      const payload =
        req.body && typeof req.body === "object" && !Array.isArray(req.body) && "values" in req.body
          ? (req.body as any).values
          : req.body;
      const normalized = normalizeSystemConfigPatch(payload ?? {});
      const values = updateSystemConfigValues(normalized);
      res.json({ values });
    } catch (error: any) {
      console.error("Update system config error:", error);
      res.status(400).json({ error: error?.message ?? "Invalid system config payload." });
    }
  });

  app.get("/api/backups", async (_req, res) => {
    try {
      const snapshots = await listBackupSnapshots();
      res.json(snapshots);
    } catch (error: any) {
      console.error("List backups error:", error);
      res.status(500).json({ error: error?.message ?? "Failed to list backups." });
    }
  });

  app.post("/api/backups", async (_req, res) => {
    try {
      const snapshot = await createBackupSnapshot();
      res.status(201).json(snapshot);
    } catch (error: any) {
      console.error("Create backup error:", error);
      res.status(500).json({ error: error?.message ?? "Failed to create backup." });
    }
  });

  app.post("/api/backups/latest/restore", async (_req, res) => {
    try {
      const snapshots = await listBackupSnapshots();
      if (snapshots.length === 0) {
        return res.status(404).json({ error: "No backup available." });
      }

      const restored = await restoreBackupSnapshot(snapshots[0].id);
      res.json(restored);
    } catch (error: any) {
      console.error("Restore backup error:", error);
      res.status(500).json({ error: error?.message ?? "Failed to restore backup." });
    }
  });

  app.post("/api/backups/:id/restore", async (req, res) => {
    try {
      const backupId = String(req.params.id ?? "").trim();
      if (!backupId) {
        return res.status(400).json({ error: "Backup id is required." });
      }

      const snapshot = await readBackupSnapshot(backupId);
      if (!snapshot) {
        return res.status(404).json({ error: "Backup snapshot not found." });
      }

      const restored = await restoreBackupSnapshot(backupId);
      res.json(restored);
    } catch (error: any) {
      console.error("Restore backup by id error:", error);
      res.status(500).json({ error: error?.message ?? "Failed to restore backup." });
    }
  });

  app.post("/api/upload-chunk", upload.single("chunk"), async (req, res) => {
    try {
      const fileId = String(req.body?.fileId ?? "").trim();
      const chunkIndex = String(req.body?.chunkIndex ?? "").trim();
      const chunk = req.file;

      if (!fileId) {
        return res.status(400).json({ error: "Missing fileId" });
      }

      if (!chunk) {
        return res.status(400).json({ error: "No chunk provided" });
      }

      const chunkDir = path.join(TEMP_UPLOAD_DIR, fileId);
      if (!fs.existsSync(chunkDir)) {
        fs.mkdirSync(chunkDir, { recursive: true });
      }

      const chunkPath = path.join(chunkDir, chunkIndex);
      await moveFile(chunk.path, chunkPath);

      res.json({ success: true });
    } catch (error: any) {
      console.error("Chunk upload error:", error);
      res.status(500).json({ error: error?.message ?? "Chunk upload failed" });
    }
  });

  app.post("/api/transcribe-chunked", async (req, res) => {
    try {
      const fileId = String(req.body?.fileId ?? "").trim();
      const fileName = String(req.body?.fileName ?? "audio").trim();
      const mimeType = String(req.body?.mimeType ?? "audio/mpeg").trim();
      const totalChunks = Number(req.body?.totalChunks);

      if (!fileId) {
        return res.status(400).json({ error: "Missing fileId" });
      }

      if (!Number.isInteger(totalChunks) || totalChunks <= 0) {
        return res.status(400).json({ error: "Invalid totalChunks" });
      }

      const chunkDir = path.join(TEMP_UPLOAD_DIR, fileId);
      if (!fs.existsSync(chunkDir)) {
        return res.status(400).json({ error: "Uploaded chunks not found. Please upload again." });
      }

      const job = createJob({
        source: "chunks",
        fileName,
        mimeType,
        fileId,
        totalChunks,
      });

      registerJob(job, { persistExistingLogs: true });
      void runTranscriptionJob(job.id);

      res.status(202).json({
        jobId: job.id,
        status: "queued",
        progress: 0,
        message: "Job queued.",
      });
    } catch (error: any) {
      console.error("Transcription enqueue error:", error);
      res.status(500).json({ error: error?.message ?? "Failed to start transcription" });
    }
  });

  app.post("/api/records", upload.single("file"), async (req, res) => {
    const uploaded = req.file;

    try {
      if (!uploaded) {
        return res.status(400).json({ error: "No audio file provided." });
      }

      const mimeType = String(uploaded.mimetype || "application/octet-stream").trim();
      if (!mimeType.startsWith("audio/")) {
        await fs.promises.rm(uploaded.path, { force: true }).catch(() => undefined);
        return res.status(400).json({ error: "Only audio files are supported." });
      }

      const id = randomUUID();
      const normalizedName = decodePotentialMojibakeName(uploaded.originalname || "").trim();
      const finalName = normalizedName || `audio-${id}`;
      const ext = resolveAudioExtension(mimeType, finalName);
      const audioPath = path.join(AUDIO_DIR, `${id}${ext}`);

      await moveFile(uploaded.path, audioPath);

      const row = insertRecord({
        id,
        name: finalName,
        size: uploaded.size,
        mimeType,
        audioPath,
        subtitles: [],
      });

      res.status(201).json(toAudioRecord(row));
    } catch (error: any) {
      if (uploaded) {
        await fs.promises.rm(uploaded.path, { force: true }).catch(() => undefined);
      }
      console.error("Create record error:", error);
      res.status(500).json({ error: error?.message ?? "Failed to save audio record." });
    }
  });

  app.get("/api/records", (_req, res) => {
    try {
      const rows = listRecordRows();
      res.json(rows.map(toAudioRecord));
    } catch (error: any) {
      console.error("List records error:", error);
      res.status(500).json({ error: error?.message ?? "Failed to list records." });
    }
  });

  app.get("/api/records/:id/audio", (req, res) => {
    try {
      const row = getRecordRow(req.params.id);
      if (!row) {
        return res.status(404).json({ error: "Record not found." });
      }

      sendAudioFile(req, res, row);
    } catch (error: any) {
      console.error("Get record audio error:", error);
      res.status(500).json({ error: error?.message ?? "Failed to read audio." });
    }
  });

  app.get("/api/records/:id", (req, res) => {
    try {
      const row = getRecordRow(req.params.id);
      if (!row) {
        return res.status(404).json({ error: "Record not found." });
      }

      res.json(toAudioRecord(row));
    } catch (error: any) {
      console.error("Get record error:", error);
      res.status(500).json({ error: error?.message ?? "Failed to get record." });
    }
  });

  app.get("/api/records/:id/active-job", (req, res) => {
    try {
      const row = getRecordRow(req.params.id);
      if (!row) {
        return res.status(404).json({ error: "Record not found." });
      }

      const activeJob = getActiveRecordJob(row.id);
      res.json({
        job: activeJob ? toPublicJob(activeJob) : null,
      });
    } catch (error: any) {
      console.error("Get active record job error:", error);
      res.status(500).json({ error: error?.message ?? "Failed to get active record job." });
    }
  });

  app.patch("/api/records/:id/subtitles", (req, res) => {
    try {
      const raw = Array.isArray(req.body) ? req.body : req.body?.subtitles;
      const subtitles = normalizeSubtitles(raw);

      const updated = updateRecordSubtitlesById(req.params.id, subtitles);
      if (!updated) {
        return res.status(404).json({ error: "Record not found." });
      }

      res.json(toAudioRecord(updated));
    } catch (error: any) {
      console.error("Update subtitles error:", error);
      res.status(400).json({ error: error?.message ?? "Invalid subtitles payload." });
    }
  });

  app.get("/api/records/:id/subtitle-versions", (req, res) => {
    try {
      const row = getRecordRow(req.params.id);
      if (!row) {
        return res.status(404).json({ error: "Record not found." });
      }
      res.json({ versions: listSubtitleVersionSummaries(row.id) });
    } catch (error: any) {
      console.error("List subtitle versions error:", error);
      res.status(500).json({ error: error?.message ?? "Failed to list subtitle versions." });
    }
  });

  app.post("/api/records/:id/subtitle-versions/:versionId/restore", (req, res) => {
    try {
      const row = getRecordRow(req.params.id);
      if (!row) {
        return res.status(404).json({ error: "Record not found." });
      }

      const restored = restoreSubtitleVersionById(row.id, req.params.versionId);
      if (!restored) {
        return res.status(404).json({ error: "Subtitle version not found." });
      }

      res.json(toAudioRecord(restored));
    } catch (error: any) {
      console.error("Restore subtitle version error:", error);
      res.status(500).json({ error: error?.message ?? "Failed to restore subtitle version." });
    }
  });

  app.get("/api/records/:id/subtitles/export", (req, res) => {
    try {
      const row = getRecordRow(req.params.id);
      if (!row) {
        return res.status(404).json({ error: "Record not found." });
      }

      const subtitles = parseStoredSubtitles(row.subtitles_json);
      const format = String(req.query?.format ?? "srt").trim().toLowerCase();
      const baseName = decodePotentialMojibakeName(row.name).replace(/\.[^/.]+$/, "") || row.id;

      if (format === "json") {
        const fileName = buildDownloadFileName(baseName, ".json");
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Content-Disposition", buildContentDisposition(fileName));
        return res.send(JSON.stringify(subtitles, null, 2));
      }

      if (format === "txt") {
        const fileName = buildDownloadFileName(baseName, ".txt");
        const content = subtitles.map((subtitle) => subtitle.text).join("\n");
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.setHeader("Content-Disposition", buildContentDisposition(fileName));
        return res.send(content);
      }

      const fileName = buildDownloadFileName(baseName, ".srt");
      res.setHeader("Content-Type", "application/x-subrip; charset=utf-8");
      res.setHeader("Content-Disposition", buildContentDisposition(fileName));
      return res.send(subtitlesToSrt(subtitles));
    } catch (error: any) {
      console.error("Export subtitles error:", error);
      res.status(500).json({ error: error?.message ?? "Failed to export subtitles." });
    }
  });

  app.post("/api/records/:id/transcribe", (req, res) => {
    try {
      const row = getRecordRow(req.params.id);
      if (!row) {
        return res.status(404).json({ error: "Record not found." });
      }

      if (!fs.existsSync(row.audio_path)) {
        return res.status(404).json({ error: "Audio file not found." });
      }

      const running = getActiveRecordJob(req.params.id);
      if (running) {
        return res.status(409).json({
          error: "A transcription job is already running for this record.",
          jobId: running.id,
        });
      }

      const job = createJob({
        source: "record",
        recordId: row.id,
        fileName: row.name,
        mimeType: row.mime_type,
        inputFilePath: row.audio_path,
        shouldCleanupInputFile: false,
      });

      registerJob(job, { persistExistingLogs: true });
      void runTranscriptionJob(job.id);

      res.status(202).json({
        jobId: job.id,
        status: "queued",
        progress: 0,
        message: "Job queued.",
      });
    } catch (error: any) {
      console.error("Record transcription enqueue error:", error);
      res.status(500).json({ error: error?.message ?? "Failed to start transcription" });
    }
  });

  app.delete("/api/records/:id", async (req, res) => {
    try {
      const running = getActiveRecordJob(req.params.id);
      if (running) {
        return res.status(409).json({
          error: "This record is currently transcribing. Please wait for completion.",
          jobId: running.id,
        });
      }

      const deleted = deleteRecordById(req.params.id);
      if (!deleted) {
        return res.status(404).json({ error: "Record not found." });
      }

      await fs.promises.rm(deleted.audio_path, { force: true }).catch(() => undefined);
      res.json({ success: true });
    } catch (error: any) {
      console.error("Delete record error:", error);
      res.status(500).json({ error: error?.message ?? "Failed to delete record." });
    }
  });

  app.get("/api/transcribe-jobs/:jobId", (req, res) => {
    const liveJob = jobs.get(req.params.jobId);
    if (liveJob) {
      return res.json(toPublicJob(liveJob));
    }

    const persistedJob = getPersistedJob(req.params.jobId);
    if (!persistedJob) {
      return res.status(404).json({ error: "Job not found or expired." });
    }

    res.json(toPublicJob(persistedJob));
  });

  app.post("/api/transcribe-jobs/:jobId/cancel", (req, res) => {
    const job = requestJobCancellation(req.params.jobId);
    if (job) {
      return res.json(toPublicJob(job));
    }

    const persisted = getPersistedJob(req.params.jobId);
    if (!persisted) {
      return res.status(404).json({ error: "Job not found." });
    }

    if (persisted.status === "queued" || persisted.status === "processing") {
      registerJob(persisted, { persistSnapshot: false, persistExistingLogs: false });
      updateJob(persisted.id, {
        status: "cancelled",
        progress: 100,
        message: "Transcription cancelled.",
        cancelRequested: true,
        finishedAt: Date.now(),
      });
      const cancelled = jobs.get(persisted.id);
      return res.json(toPublicJob(cancelled ?? persisted));
    }

    res.json(toPublicJob(persisted));
  });

  app.delete("/api/transcribe-jobs/:jobId", async (req, res) => {
    const liveJob = jobs.get(req.params.jobId);
    const persistedJob = getPersistedJob(req.params.jobId);
    if (!liveJob && !persistedJob) {
      return res.status(404).json({ error: "Job not found or expired." });
    }

    if ((liveJob?.status === "queued" || liveJob?.status === "processing")) {
      requestJobCancellation(liveJob.id);
      return res.status(202).json({
        success: true,
        message: "Cancellation requested.",
      });
    }

    if (persistedJob && (persistedJob.status === "queued" || persistedJob.status === "processing")) {
      registerJob(persistedJob, { persistSnapshot: false, persistExistingLogs: false });
      updateJob(persistedJob.id, {
        status: "cancelled",
        progress: 100,
        message: "Transcription cancelled.",
        cancelRequested: true,
        finishedAt: Date.now(),
      });
      return res.status(202).json({
        success: true,
        message: "Cancellation requested.",
      });
    }

    await cleanupJobFile(liveJob ?? persistedJob ?? undefined);
    jobs.delete(req.params.jobId);
    clearJobRuntime(req.params.jobId);
    deletePersistedJob(req.params.jobId);

    const timer = jobCleanupTimers.get(req.params.jobId);
    if (timer) {
      clearTimeout(timer);
      jobCleanupTimers.delete(req.params.jobId);
    }

    res.json({ success: true });
  });

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });

  server.setTimeout(15 * 60 * 1000);
}

startServer();
