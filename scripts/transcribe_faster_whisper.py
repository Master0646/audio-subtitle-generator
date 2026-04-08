#!/usr/bin/env python3
import argparse
import json
import sys
from pathlib import Path


def emit(event: dict) -> None:
    print(json.dumps(event, ensure_ascii=False), flush=True)


def parse_bool(value: str) -> bool:
    return str(value).strip().lower() in {"1", "true", "yes", "y", "on"}


def main() -> int:
    parser = argparse.ArgumentParser(description="Transcribe audio with faster-whisper and emit JSON progress.")
    parser.add_argument("--input", required=True, help="Input audio file path")
    parser.add_argument("--output", required=True, help="Output subtitles JSON path")
    parser.add_argument("--model", default="small", help="Whisper model size/name")
    parser.add_argument("--device", default="auto", help="Device: auto/cpu/cuda")
    parser.add_argument("--compute-type", default="int8", help="Compute type")
    parser.add_argument("--batch-size", type=int, default=8, help="Batch size for batched pipeline")
    parser.add_argument("--language", default="zh", help="Language code, e.g. zh/en, or auto")
    parser.add_argument("--beam-size", type=int, default=5, help="Beam search size for accuracy")
    parser.add_argument(
        "--condition-on-previous-text",
        default="true",
        help="Whether to condition on previous text: true/false",
    )
    parser.add_argument(
        "--to-simplified",
        default="true",
        help="Convert output to Simplified Chinese using OpenCC: true/false",
    )
    parser.add_argument(
        "--initial-prompt",
        default="请输出简体中文字幕，保留原句语义并合理断句。",
        help="Optional prompt for decoding guidance",
    )
    parser.add_argument(
        "--hotwords",
        default="",
        help="Comma-separated hotwords/terms to boost recognition",
    )
    args = parser.parse_args()

    input_path = Path(args.input)
    output_path = Path(args.output)

    if not input_path.exists():
        raise FileNotFoundError(f"Input audio not found: {input_path}")

    emit({"type": "progress", "progress": 8, "message": "Loading faster-whisper model..."})

    from faster_whisper import BatchedInferencePipeline, WhisperModel

    model = WhisperModel(
        args.model,
        device=args.device,
        compute_type=args.compute_type,
    )
    pipeline = BatchedInferencePipeline(model=model)

    emit({"type": "progress", "progress": 20, "message": "Model loaded. Running transcription..."})

    language = None if args.language.lower() == "auto" else args.language
    condition_on_previous_text = parse_bool(args.condition_on_previous_text)
    to_simplified = parse_bool(args.to_simplified)

    converter = None
    if to_simplified:
        try:
            from opencc import OpenCC

            converter = OpenCC("t2s")
        except Exception as exc:
            emit(
                {
                    "type": "progress",
                    "progress": 22,
                    "message": f"OpenCC unavailable, skipping Simplified conversion: {exc}",
                }
            )

    transcribe_kwargs = {
        "language": language,
        "vad_filter": True,
        "vad_parameters": {"min_silence_duration_ms": 500},
        "beam_size": max(1, args.beam_size),
        "condition_on_previous_text": condition_on_previous_text,
        "batch_size": max(1, args.batch_size),
        "word_timestamps": False,
        "temperature": 0.0,
    }

    initial_prompt = (args.initial_prompt or "").strip()
    if initial_prompt:
        transcribe_kwargs["initial_prompt"] = initial_prompt

    hotwords = (args.hotwords or "").strip()
    if hotwords:
        transcribe_kwargs["hotwords"] = hotwords

    segments, info = pipeline.transcribe(str(input_path), **transcribe_kwargs)

    total_duration = float(getattr(info, "duration", 0.0) or 0.0)
    subtitles = []
    last_progress = 20

    for index, segment in enumerate(segments, start=1):
        text = (segment.text or "").strip()
        if text:
            if converter is not None:
                text = converter.convert(text)

            subtitles.append(
                {
                    "start": round(float(segment.start), 3),
                    "end": round(float(segment.end), 3),
                    "text": text,
                }
            )

        if total_duration > 0:
            progress = min(95, 20 + int((float(segment.end) / total_duration) * 72))
        else:
            progress = min(95, 20 + index)

        if progress > last_progress:
            last_progress = progress
            emit({"type": "progress", "progress": progress, "message": f"Transcribing... {progress}%"})

    emit({"type": "progress", "progress": 98, "message": "Finalizing subtitles..."})

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(subtitles, ensure_ascii=False), encoding="utf-8")

    emit(
        {
            "type": "progress",
            "progress": 100,
            "message": f"Done. Generated {len(subtitles)} subtitle segments.",
        }
    )

    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        emit({"type": "error", "message": str(exc)})
        print(str(exc), file=sys.stderr)
        raise
