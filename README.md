<h1 align="center">Audio Subtitle Generator</h1>

<p align="center">
  本地优先、支持云端回退的音频字幕生成工具。<br/>
  提供字幕编辑、版本回滚、备份恢复和多格式导出，适合中文音频场景。
</p>

<p align="center">
  <a href="https://github.com/Master0646/audio-subtitle-generator">GitHub</a>
  ·
  <a href="#快速开始">快速开始</a>
  ·
  <a href="#api-速查">API 速查</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white" alt="Node.js 18+"/>
  <img src="https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white" alt="TypeScript"/>
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=000" alt="React 19"/>
  <img src="https://img.shields.io/badge/Express-4.x-000000?logo=express&logoColor=white" alt="Express 4"/>
</p>

## 界面截图

> 以下截图基于本地开发环境运行时采集（示例数据仅用于演示）。

### 功能演示动图（字幕编辑 + 沉浸式）

![功能演示动图（字幕编辑 + 沉浸式）](output/playwright/ui-edit-immersive-demo.gif)

### 1) 主界面（音频库与空状态）

![主界面（音频库与空状态）](output/playwright/ui-library-empty-state.png)

### 2) 字幕播放与编辑视图

![字幕播放与编辑视图](output/playwright/ui-player-subtitle-view.png)

### 3) 系统设置面板（引擎与模型配置）

![系统设置面板（引擎与模型配置）](output/playwright/ui-system-settings.png)

## 项目亮点

- 本地优先转写：默认使用 `faster-whisper`，无云依赖也可运行。
- 智能回退策略：本地不可用时可自动回退 Gemini 或 OpenAI 兼容接口。
- 长音频友好：异步任务队列、进度日志、任务取消与恢复。
- 字幕可运维：支持字幕历史版本、回滚、导出（`srt/txt/json`）。
- 数据可恢复：内置库备份快照与一键恢复。
- 双语界面：内置简体中文/英文 UI。

## 技术栈

- 前端：React 19 + TypeScript + Vite
- 后端：Express + TypeScript（单服务同时承载 API 与前端）
- 存储：SQLite（`data/records.db`）+ 本地音频文件（`data/audio/`）
- 本地 ASR：Python `faster-whisper`
- 云端 ASR/后处理：Gemini / OpenAI-compatible API

## 架构概览

```mermaid
flowchart LR
  A["Browser (React UI)"] --> B["Express API"]
  B --> C["SQLite (records.db)"]
  B --> D["Local Files (data/audio)"]
  B --> E["Python Worker (faster-whisper)"]
  B --> F["Gemini API"]
  B --> G["OpenAI-compatible API"]
```

## 快速开始

### 1. 环境要求

- Node.js `>= 18`
- Python `>= 3.9`
- macOS / Linux / Windows（建议具备可用的 Python 环境）

### 2. 安装依赖

```bash
npm install
python3 -m pip install -r requirements.txt
```

### 3. 配置环境变量

```bash
cp .env.example .env.local
```

按需修改 `.env.local`，至少配置一种可用转写方式。

### 4. 启动开发环境

```bash
npm run dev
```

打开 [http://localhost:3000](http://localhost:3000)

## 转写模式说明

`TRANSCRIBE_ENGINE` 支持以下模式：

| 模式 | 说明 | 必填配置 |
| --- | --- | --- |
| `auto` | 先本地 `faster-whisper`，失败后回退云端 | 推荐配置 `TRANSCRIBE_CLOUD_PROVIDER` |
| `faster-whisper` | 仅本地转写 | 无（可选调优参数） |
| `gemini` | 仅 Gemini 云转写 | `GEMINI_API_KEY` |
| `openai-compatible` | 仅 OpenAI 兼容接口 | `OPENAI_COMPAT_BASE_URL` + `OPENAI_COMPAT_API_KEY` |

默认中文优化参数：

- `FASTER_WHISPER_LANGUAGE=zh`
- `FASTER_WHISPER_BEAM_SIZE=5`
- `FASTER_WHISPER_TO_SIMPLIFIED=true`
- `TRANSCRIBE_ENABLE_LLM_POST_CORRECTION=true`

## 常用命令

```bash
# 开发
npm run dev

# 类型检查
npm run lint

# 构建前端
npm run build

# 生产启动（需先 build，并设置 NODE_ENV）
NODE_ENV=production npm run start
```

## API 速查

### 记录与字幕

- `POST /api/records` 上传音频并创建记录
- `GET /api/records` 获取记录列表
- `GET /api/records/:id` 获取记录详情
- `GET /api/records/:id/audio` 音频流
- `PATCH /api/records/:id/subtitles` 更新字幕
- `GET /api/records/:id/subtitles/export?format=srt|txt|json` 导出字幕
- `DELETE /api/records/:id` 删除记录

### 任务与进度

- `POST /api/records/:id/transcribe` 启动转写任务
- `GET /api/records/:id/active-job` 获取记录当前活跃任务
- `GET /api/transcribe-jobs/:jobId` 获取任务状态与日志
- `POST /api/transcribe-jobs/:jobId/cancel` 取消任务
- `DELETE /api/transcribe-jobs/:jobId` 清理任务

### 版本与备份

- `GET /api/records/:id/subtitle-versions` 字幕版本列表
- `POST /api/records/:id/subtitle-versions/:versionId/restore` 恢复指定字幕版本
- `GET /api/backups` 备份快照列表
- `POST /api/backups` 创建备份快照
- `POST /api/backups/latest/restore` 恢复最近一次备份
- `POST /api/backups/:id/restore` 恢复指定备份

### 系统配置

- `GET /api/system-config/schema` 配置字段定义
- `GET /api/system-config` 当前配置值
- `PATCH /api/system-config` 更新配置值

## 数据目录

```text
data/
  records.db        # 元数据与任务信息
  audio/            # 音频文件
  backups/          # 备份快照
scripts/
  transcribe_faster_whisper.py
```

## 性能调优建议

- 本地速度优先：`FASTER_WHISPER_MODEL=tiny` 或 `base`
- 中文质量优先：`FASTER_WHISPER_MODEL=medium` 且 `FASTER_WHISPER_LANGUAGE=zh`
- 专业术语增强：设置 `FASTER_WHISPER_HOTWORDS` 与 `TRANSCRIBE_DOMAIN_HINT`
- 长任务稳定性：开发环境可保持 `DISABLE_HMR=true`

## 安全说明

- 不要提交 `.env.local` 或任何真实密钥文件。
- 若曾在本地脚本中硬编码 API Key，推送前请先清理并轮换密钥。
- 推荐优先使用环境变量或系统配置面板管理密钥。

## 贡献

欢迎提交 Issue / PR 来改进功能与稳定性。  
建议 PR 包含以下内容：

- 变更动机与影响范围
- 关键截图或日志（如涉及 UI/任务流）
- 回归验证步骤
