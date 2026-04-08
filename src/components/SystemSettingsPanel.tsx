import React, { useEffect, useMemo, useState } from "react";
import { Loader2, Settings2, X } from "lucide-react";
import {
  SystemConfigField,
  SystemConfigValues,
  getSystemConfigSchema,
  getSystemConfigValues,
  updateSystemConfig,
} from "../lib/storage";
import { TranslationKey, useI18n } from "../lib/i18n";

type SystemSettingsPanelProps = {
  open: boolean;
  onClose: () => void;
};

const GROUP_ORDER = ["General", "OpenAI Compatible", "Faster Whisper", "Post Correction", "Diarization"];

const GROUP_TRANSLATION_KEY_MAP: Record<string, TranslationKey> = {
  General: "groupGeneral",
  "OpenAI Compatible": "groupOpenAiCompatible",
  "Faster Whisper": "groupFasterWhisper",
  "Post Correction": "groupPostCorrection",
  Diarization: "groupDiarization",
};

const FIELD_TRANSLATION_KEY_MAP: Record<string, { label: TranslationKey; description: TranslationKey }> = {
  TRANSCRIBE_ENGINE: {
    label: "sc_TRANSCRIBE_ENGINE_label",
    description: "sc_TRANSCRIBE_ENGINE_desc",
  },
  TRANSCRIBE_CLOUD_PROVIDER: {
    label: "sc_TRANSCRIBE_CLOUD_PROVIDER_label",
    description: "sc_TRANSCRIBE_CLOUD_PROVIDER_desc",
  },
  GEMINI_API_KEY: {
    label: "sc_GEMINI_API_KEY_label",
    description: "sc_GEMINI_API_KEY_desc",
  },
  GEMINI_MODEL: {
    label: "sc_GEMINI_MODEL_label",
    description: "sc_GEMINI_MODEL_desc",
  },
  OPENAI_COMPAT_BASE_URL: {
    label: "sc_OPENAI_COMPAT_BASE_URL_label",
    description: "sc_OPENAI_COMPAT_BASE_URL_desc",
  },
  OPENAI_COMPAT_API_KEY: {
    label: "sc_OPENAI_COMPAT_API_KEY_label",
    description: "sc_OPENAI_COMPAT_API_KEY_desc",
  },
  OPENAI_COMPAT_TRANSCRIBE_MODEL: {
    label: "sc_OPENAI_COMPAT_TRANSCRIBE_MODEL_label",
    description: "sc_OPENAI_COMPAT_TRANSCRIBE_MODEL_desc",
  },
  FASTER_WHISPER_MODEL: {
    label: "sc_FASTER_WHISPER_MODEL_label",
    description: "sc_FASTER_WHISPER_MODEL_desc",
  },
  FASTER_WHISPER_DEVICE: {
    label: "sc_FASTER_WHISPER_DEVICE_label",
    description: "sc_FASTER_WHISPER_DEVICE_desc",
  },
  FASTER_WHISPER_COMPUTE_TYPE: {
    label: "sc_FASTER_WHISPER_COMPUTE_TYPE_label",
    description: "sc_FASTER_WHISPER_COMPUTE_TYPE_desc",
  },
  FASTER_WHISPER_BATCH_SIZE: {
    label: "sc_FASTER_WHISPER_BATCH_SIZE_label",
    description: "sc_FASTER_WHISPER_BATCH_SIZE_desc",
  },
  FASTER_WHISPER_LANGUAGE: {
    label: "sc_FASTER_WHISPER_LANGUAGE_label",
    description: "sc_FASTER_WHISPER_LANGUAGE_desc",
  },
  FASTER_WHISPER_BEAM_SIZE: {
    label: "sc_FASTER_WHISPER_BEAM_SIZE_label",
    description: "sc_FASTER_WHISPER_BEAM_SIZE_desc",
  },
  FASTER_WHISPER_CONDITION_ON_PREVIOUS_TEXT: {
    label: "sc_FASTER_WHISPER_CONDITION_ON_PREVIOUS_TEXT_label",
    description: "sc_FASTER_WHISPER_CONDITION_ON_PREVIOUS_TEXT_desc",
  },
  FASTER_WHISPER_TO_SIMPLIFIED: {
    label: "sc_FASTER_WHISPER_TO_SIMPLIFIED_label",
    description: "sc_FASTER_WHISPER_TO_SIMPLIFIED_desc",
  },
  FASTER_WHISPER_INITIAL_PROMPT: {
    label: "sc_FASTER_WHISPER_INITIAL_PROMPT_label",
    description: "sc_FASTER_WHISPER_INITIAL_PROMPT_desc",
  },
  FASTER_WHISPER_HOTWORDS: {
    label: "sc_FASTER_WHISPER_HOTWORDS_label",
    description: "sc_FASTER_WHISPER_HOTWORDS_desc",
  },
  TRANSCRIBE_ENABLE_LLM_POST_CORRECTION: {
    label: "sc_TRANSCRIBE_ENABLE_LLM_POST_CORRECTION_label",
    description: "sc_TRANSCRIBE_ENABLE_LLM_POST_CORRECTION_desc",
  },
  TRANSCRIBE_POST_CORRECTION_PROVIDER: {
    label: "sc_TRANSCRIBE_POST_CORRECTION_PROVIDER_label",
    description: "sc_TRANSCRIBE_POST_CORRECTION_PROVIDER_desc",
  },
  TRANSCRIBE_POST_CORRECTION_MODEL: {
    label: "sc_TRANSCRIBE_POST_CORRECTION_MODEL_label",
    description: "sc_TRANSCRIBE_POST_CORRECTION_MODEL_desc",
  },
  OPENAI_COMPAT_POST_CORRECTION_MODEL: {
    label: "sc_OPENAI_COMPAT_POST_CORRECTION_MODEL_label",
    description: "sc_OPENAI_COMPAT_POST_CORRECTION_MODEL_desc",
  },
  TRANSCRIBE_POST_CORRECTION_BATCH_SIZE: {
    label: "sc_TRANSCRIBE_POST_CORRECTION_BATCH_SIZE_label",
    description: "sc_TRANSCRIBE_POST_CORRECTION_BATCH_SIZE_desc",
  },
  TRANSCRIBE_DOMAIN_HINT: {
    label: "sc_TRANSCRIBE_DOMAIN_HINT_label",
    description: "sc_TRANSCRIBE_DOMAIN_HINT_desc",
  },
};

function getFieldValue(field: SystemConfigField, values: SystemConfigValues): string {
  return values[field.key] ?? field.defaultValue ?? "";
}

export function SystemSettingsPanel({ open, onClose }: SystemSettingsPanelProps) {
  const { t } = useI18n();
  const [schema, setSchema] = useState<SystemConfigField[]>([]);
  const [savedValues, setSavedValues] = useState<SystemConfigValues>({});
  const [draftValues, setDraftValues] = useState<SystemConfigValues>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const getLocalizedGroupName = (name: string): string => {
    const key = GROUP_TRANSLATION_KEY_MAP[name];
    return key ? t(key) : name;
  };

  const getLocalizedField = (field: SystemConfigField): { label: string; description: string } => {
    const keys = FIELD_TRANSLATION_KEY_MAP[field.key];
    if (!keys) {
      return {
        label: field.label,
        description: field.description,
      };
    }

    return {
      label: t(keys.label),
      description: t(keys.description),
    };
  };

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    setLoading(true);
    setError(null);
    setNotice(null);

    void (async () => {
      try {
        const [fields, values] = await Promise.all([getSystemConfigSchema(), getSystemConfigValues()]);
        if (cancelled) return;

        const normalized: SystemConfigValues = {};
        for (const field of fields) {
          normalized[field.key] = getFieldValue(field, values);
        }

        setSchema(fields);
        setSavedValues(normalized);
        setDraftValues(normalized);
      } catch (err: any) {
        if (!cancelled) {
          setError(err?.message || t("settingsLoadError"));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, t]);

  const grouped = useMemo(() => {
    const groups = new Map<string, SystemConfigField[]>();
    for (const field of schema) {
      const bucket = groups.get(field.group) ?? [];
      bucket.push(field);
      groups.set(field.group, bucket);
    }

    const ordered = GROUP_ORDER.filter((group) => groups.has(group)).map((group) => ({
      name: group,
      fields: groups.get(group) ?? [],
    }));

    for (const [name, fields] of groups.entries()) {
      if (!GROUP_ORDER.includes(name)) {
        ordered.push({ name, fields });
      }
    }

    return ordered;
  }, [schema]);

  const changedKeys = useMemo(() => {
    const keys: string[] = [];
    for (const field of schema) {
      if (getFieldValue(field, draftValues) !== getFieldValue(field, savedValues)) {
        keys.push(field.key);
      }
    }
    return keys;
  }, [schema, draftValues, savedValues]);

  const hasChanges = changedKeys.length > 0;

  const setDraft = (key: string, value: string) => {
    setNotice(null);
    setDraftValues((prev) => ({ ...prev, [key]: value }));
  };

  const handleReset = () => {
    setDraftValues(savedValues);
    setNotice(null);
    setError(null);
  };

  const handleSave = async () => {
    if (saving || !hasChanges) return;

    setSaving(true);
    setError(null);
    setNotice(null);

    try {
      const payload: Record<string, string> = {};
      for (const key of changedKeys) {
        payload[key] = draftValues[key] ?? "";
      }

      const updatedValues = await updateSystemConfig(payload);
      const normalized: SystemConfigValues = {};
      for (const field of schema) {
        normalized[field.key] = getFieldValue(field, updatedValues);
      }

      setSavedValues(normalized);
      setDraftValues(normalized);
      setNotice(t("settingsSavedNotice"));
    } catch (err: any) {
      setError(err?.message || t("settingsSaveError"));
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm flex justify-end">
      <div className="w-full max-w-3xl h-full bg-slate-950 border-l border-white/10 flex flex-col">
        <div className="px-6 py-4 border-b border-white/10 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg border border-indigo-400/30 bg-indigo-500/15 flex items-center justify-center">
              <Settings2 className="w-4 h-4 text-indigo-300" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">{t("settingsTitle")}</h2>
              <p className="text-xs text-white/55">{t("settingsSubtitle")}</p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg border border-white/15 text-white/70 hover:text-white hover:bg-white/10 transition-colors flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {loading ? (
            <div className="h-full flex items-center justify-center text-white/70 gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              {t("settingsLoading")}
            </div>
          ) : (
            grouped.map((section) => (
              <section key={section.name} className="bg-white/5 border border-white/10 rounded-xl p-4 space-y-4">
                <h3 className="text-sm font-semibold text-indigo-200 tracking-wide">{getLocalizedGroupName(section.name)}</h3>

                <div className="space-y-4">
                  {section.fields.map((field) => {
                    const localizedField = getLocalizedField(field);
                    const value = getFieldValue(field, draftValues);
                    const changed = getFieldValue(field, draftValues) !== getFieldValue(field, savedValues);
                    const commonClassName =
                      "w-full rounded-lg border border-white/15 bg-black/30 text-white text-sm px-3 py-2 outline-none focus:border-indigo-400/70";

                    return (
                      <div key={field.key} className="space-y-2">
                        <div className="flex items-center gap-2">
                          <label className="text-sm font-medium text-white">{localizedField.label}</label>
                          {changed && <span className="text-[11px] text-amber-300">{t("settingsModified")}</span>}
                        </div>
                        <p className="text-xs text-white/55">{localizedField.description}</p>

                        {field.input === "textarea" ? (
                          <textarea
                            className={commonClassName}
                            value={value}
                            rows={3}
                            onChange={(e) => setDraft(field.key, e.target.value)}
                          />
                        ) : field.input === "select" ? (
                          <select
                            className={commonClassName}
                            value={value}
                            onChange={(e) => setDraft(field.key, e.target.value)}
                          >
                            {(field.options ?? []).map((option) => (
                              <option key={option} value={option} className="bg-slate-900 text-white">
                                {option}
                              </option>
                            ))}
                          </select>
                        ) : field.input === "boolean" ? (
                          <select
                            className={commonClassName}
                            value={value === "true" ? "true" : "false"}
                            onChange={(e) => setDraft(field.key, e.target.value)}
                          >
                            <option value="true" className="bg-slate-900 text-white">
                              {t("settingsBooleanTrue")}
                            </option>
                            <option value="false" className="bg-slate-900 text-white">
                              {t("settingsBooleanFalse")}
                            </option>
                          </select>
                        ) : (
                          <input
                            className={commonClassName}
                            type={
                              field.input === "number"
                                ? "number"
                                : field.key.endsWith("_API_KEY")
                                  ? "password"
                                  : "text"
                            }
                            min={field.input === "number" ? field.min : undefined}
                            max={field.input === "number" ? field.max : undefined}
                            value={value}
                            onChange={(e) => setDraft(field.key, e.target.value)}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            ))
          )}
        </div>

        <div className="px-6 py-4 border-t border-white/10 space-y-3">
          {error && <div className="text-sm text-red-300 bg-red-500/10 border border-red-400/20 rounded-lg px-3 py-2">{error}</div>}
          {notice && (
            <div className="text-sm text-emerald-200 bg-emerald-500/10 border border-emerald-400/25 rounded-lg px-3 py-2">
              {notice}
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              onClick={handleReset}
              disabled={loading || saving || !hasChanges}
              className="px-3 py-2 rounded-lg border border-white/15 text-sm text-white/75 hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              {t("settingsReset")}
            </button>
            <button
              onClick={onClose}
              className="px-3 py-2 rounded-lg border border-white/15 text-sm text-white/75 hover:bg-white/10 transition-colors"
            >
              {t("settingsClose")}
            </button>
            <button
              onClick={handleSave}
              disabled={loading || saving || !hasChanges}
              className="px-4 py-2 rounded-lg bg-indigo-500 hover:bg-indigo-600 text-sm font-medium text-white disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center gap-2"
            >
              {saving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {t("settingsSaving")}
                </>
              ) : (
                t("settingsSaveChanges")
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
