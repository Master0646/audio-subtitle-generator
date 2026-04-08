import { Subtitle } from "../components/SubtitleDisplay";

export interface AudioRecord {
  id: string;
  name: string;
  size: number;
  type: string;
  subtitles: Subtitle[];
  createdAt: number;
  updatedAt: number;
  audioUrl: string;
}

export interface BackupSnapshot {
  id: string;
  createdAt: number;
  recordCount: number;
  audioCount: number;
}

export interface RestoreBackupResult {
  backupId: string;
  restoredRecords: number;
  restoredAudios: number;
}

export interface TranscriptionJobInfo {
  id: string;
  source?: "chunks" | "record";
  recordId?: string;
  fileId?: string;
  fileName?: string;
  status?: "queued" | "processing" | "completed" | "failed" | "cancelled";
  progress?: number;
  message?: string;
  logs?: Array<{
    id?: string;
    timestamp?: number;
    message?: string;
    progress?: number;
  }>;
  engine?: string;
  error?: string;
  cancelRequested?: boolean;
  createdAt?: number;
  updatedAt?: number;
  startedAt?: number;
  finishedAt?: number;
}

export type SubtitleVersionSource = "transcription" | "restore" | "snapshot";

export interface SubtitleVersionSummary {
  id: string;
  recordId: string;
  source: SubtitleVersionSource;
  note: string;
  segmentCount: number;
  createdAt: number;
  isCurrent: boolean;
}

export type SystemConfigInputType = "text" | "textarea" | "number" | "boolean" | "select" | "csv";

export interface SystemConfigField {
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
}

export type SystemConfigValues = Record<string, string>;

async function extractError(response: Response, fallback: string): Promise<string> {
  try {
    const payload = await response.json();
    if (typeof payload?.error === "string" && payload.error.trim()) {
      return payload.error;
    }
  } catch {
    // ignore json parse failures and use fallback
  }
  return fallback;
}

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) return;
  throw new Error(await extractError(response, fallback));
}

export async function saveRecord(file: File, subtitles: Subtitle[] = []): Promise<AudioRecord> {
  const formData = new FormData();
  formData.append("file", file);

  const createRes = await fetch("/api/records", {
    method: "POST",
    body: formData,
  });

  await ensureOk(createRes, "Failed to save audio record.");
  let record: AudioRecord = await createRes.json();

  if (subtitles.length > 0) {
    const updated = await updateRecordSubtitles(record.id, subtitles);
    if (updated) {
      record = updated;
    }
  }

  return record;
}

export async function updateRecordSubtitles(id: string, subtitles: Subtitle[]): Promise<AudioRecord | null> {
  const response = await fetch(`/api/records/${encodeURIComponent(id)}/subtitles`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ subtitles }),
  });

  if (response.status === 404) {
    return null;
  }

  await ensureOk(response, "Failed to update subtitles.");
  return (await response.json()) as AudioRecord;
}

export async function getAllRecords(): Promise<AudioRecord[]> {
  const response = await fetch("/api/records");
  await ensureOk(response, "Failed to load records.");
  return (await response.json()) as AudioRecord[];
}

export async function getRecord(id: string): Promise<AudioRecord | null> {
  const response = await fetch(`/api/records/${encodeURIComponent(id)}`);

  if (response.status === 404) {
    return null;
  }

  await ensureOk(response, "Failed to load record.");
  return (await response.json()) as AudioRecord;
}

export async function getActiveRecordTranscriptionJob(recordId: string): Promise<TranscriptionJobInfo | null> {
  const response = await fetch(`/api/records/${encodeURIComponent(recordId)}/active-job`);
  if (response.status === 404) {
    return null;
  }
  await ensureOk(response, "Failed to load active transcription job.");
  const payload = (await response.json()) as { job?: TranscriptionJobInfo | null };
  return payload.job ?? null;
}

export async function deleteRecord(id: string): Promise<void> {
  const response = await fetch(`/api/records/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });

  if (response.status === 404) {
    return;
  }

  await ensureOk(response, "Failed to delete record.");
}

export async function createBackupSnapshot(): Promise<BackupSnapshot> {
  const response = await fetch("/api/backups", {
    method: "POST",
  });
  await ensureOk(response, "Failed to create backup.");
  return (await response.json()) as BackupSnapshot;
}

export async function listBackupSnapshots(): Promise<BackupSnapshot[]> {
  const response = await fetch("/api/backups");
  await ensureOk(response, "Failed to list backups.");
  const payload = (await response.json()) as unknown;
  return Array.isArray(payload) ? (payload as BackupSnapshot[]) : [];
}

export async function restoreLatestBackup(): Promise<RestoreBackupResult> {
  const response = await fetch("/api/backups/latest/restore", {
    method: "POST",
  });
  await ensureOk(response, "Failed to restore backup.");
  return (await response.json()) as RestoreBackupResult;
}

export async function restoreBackupById(backupId: string): Promise<RestoreBackupResult> {
  const response = await fetch(`/api/backups/${encodeURIComponent(backupId)}/restore`, {
    method: "POST",
  });
  await ensureOk(response, "Failed to restore backup.");
  return (await response.json()) as RestoreBackupResult;
}

export async function listSubtitleVersions(recordId: string): Promise<SubtitleVersionSummary[]> {
  const response = await fetch(`/api/records/${encodeURIComponent(recordId)}/subtitle-versions`);
  await ensureOk(response, "Failed to list subtitle versions.");
  const payload = (await response.json()) as { versions?: SubtitleVersionSummary[] };
  return Array.isArray(payload.versions) ? payload.versions : [];
}

export async function restoreSubtitleVersion(
  recordId: string,
  versionId: string
): Promise<AudioRecord | null> {
  const response = await fetch(
    `/api/records/${encodeURIComponent(recordId)}/subtitle-versions/${encodeURIComponent(versionId)}/restore`,
    { method: "POST" }
  );

  if (response.status === 404) {
    return null;
  }

  await ensureOk(response, "Failed to restore subtitle version.");
  return (await response.json()) as AudioRecord;
}

export async function cancelTranscriptionJob(jobId: string): Promise<void> {
  const response = await fetch(`/api/transcribe-jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: "POST",
  });
  await ensureOk(response, "Failed to cancel transcription job.");
}

export async function getSystemConfigSchema(): Promise<SystemConfigField[]> {
  const response = await fetch("/api/system-config/schema");
  await ensureOk(response, "Failed to load system config schema.");
  const payload = (await response.json()) as { fields?: SystemConfigField[] };
  return Array.isArray(payload.fields) ? payload.fields : [];
}

export async function getSystemConfigValues(): Promise<SystemConfigValues> {
  const response = await fetch("/api/system-config");
  await ensureOk(response, "Failed to load system config values.");
  const payload = (await response.json()) as { values?: SystemConfigValues };
  return payload.values && typeof payload.values === "object" ? payload.values : {};
}

export async function updateSystemConfig(
  values: Record<string, string | number | boolean | null>
): Promise<SystemConfigValues> {
  const response = await fetch("/api/system-config", {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ values }),
  });
  await ensureOk(response, "Failed to update system config.");
  const payload = (await response.json()) as { values?: SystemConfigValues };
  return payload.values && typeof payload.values === "object" ? payload.values : {};
}
