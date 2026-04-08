<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://github.com/user-attachments/assets/0aa67016-6eaf-458a-adb2-6e31a0763ed6" />
</div>

# AI Subtitle Generator

This project runs a React + Express app for audio subtitle generation.

## Local Run

### 1) Install Node dependencies

```bash
npm install
```

### 2) Install Python dependencies (for local faster-whisper engine)

```bash
python3 -m pip install -r requirements.txt
```

### 3) Configure env

Copy `.env.example` to `.env.local`, then configure at least one cloud provider key:

- Gemini: `GEMINI_API_KEY`
- OpenAI-compatible: `OPENAI_COMPAT_BASE_URL` + `OPENAI_COMPAT_API_KEY`

```bash
cp .env.example .env.local
```

You can choose transcription engine with `TRANSCRIBE_ENGINE`:

- `auto` (default): local `faster-whisper` first, fallback to `TRANSCRIBE_CLOUD_PROVIDER`
- `faster-whisper`: local only
- `gemini`: cloud only
- `openai-compatible`: cloud only (OpenAI-compatible API)

The system settings panel (`Settings`) also supports editing provider/model config from frontend, including:

- engine/provider switching
- Gemini/OpenAI-compatible model candidates
- OpenAI-compatible base URL and API key
- post-correction provider/model candidates

For Chinese audio quality, defaults are tuned to:

- `FASTER_WHISPER_LANGUAGE=zh`
- `FASTER_WHISPER_BEAM_SIZE=5`
- `FASTER_WHISPER_TO_SIMPLIFIED=true` (force Simplified Chinese output)
- `TRANSCRIBE_ENABLE_LLM_POST_CORRECTION=true` (LLM second-pass correction after ASR)

### 4) Start app

```bash
npm run dev
```

Open: `http://localhost:3000`

## Notes

- Audio library now uses local persistence:
  - SQLite metadata database: `data/records.db`
  - Audio files: `data/audio/`
- Main library APIs:
  - `POST /api/records` upload audio
  - `GET /api/records` list records
  - `GET /api/records/:id` get record detail
  - `GET /api/records/:id/audio` stream audio
  - `PATCH /api/records/:id/subtitles` save manual subtitle edits
  - `GET /api/records/:id/subtitle-versions` list subtitle versions
  - `POST /api/records/:id/subtitle-versions/:versionId/restore` restore a subtitle version
  - `GET /api/records/:id/subtitles/export?format=srt|txt|json` one-click export subtitles
  - `POST /api/records/:id/transcribe` start async transcription job
  - `DELETE /api/records/:id` delete record
  - `GET /api/backups` list backups
  - `POST /api/backups` create backup snapshot
  - `POST /api/backups/:id/restore` restore a specific backup snapshot
  - `POST /api/backups/latest/restore` restore latest backup snapshot
  - `POST /api/transcribe-jobs/:jobId/cancel` cancel transcription job
- Long audio is processed as an async job with progress polling (`/api/transcribe-jobs/:jobId`).
- Upload chunks are stored in system temp directory to avoid Vite dev refresh issues.
- If local transcription is slow, try lower model (`FASTER_WHISPER_MODEL=tiny` or `base`) or tune `FASTER_WHISPER_BATCH_SIZE`.
- If accuracy is still low, try `FASTER_WHISPER_MODEL=medium` and keep `FASTER_WHISPER_LANGUAGE=zh`.
- For domain terms, set `FASTER_WHISPER_HOTWORDS` and optional `TRANSCRIBE_DOMAIN_HINT` to improve post-correction.
