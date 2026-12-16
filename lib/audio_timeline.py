from __future__ import annotations

import math
import re
from typing import Any

import torch
import torchaudio.functional

TIMELINE_SAMPLE_RATE = 32000
MAX_SCENE_SECONDS = 15.0
MAX_REFERENCE_SECONDS = 15.0
_AUDIO_INPUT = re.compile(r"^audio_(\d+)$")


def parse_timeline_state(raw: str | None) -> dict[str, dict[str, Any]]:
    import json

    try:
        state = json.loads(raw or "{}")
    except (TypeError, ValueError) as exc:
        raise ValueError("[ArtThreads] Audio Timeline: invalid saved timeline state") from exc

    if not isinstance(state, dict):
        raise ValueError("[ArtThreads] Audio Timeline: saved timeline state must be an object")

    raw_tracks = state.get("tracks", {})
    if not isinstance(raw_tracks, dict):
        raise ValueError("[ArtThreads] Audio Timeline: track state must be an object")

    tracks = {}
    for name, value in raw_tracks.items():
        if not isinstance(name, str) or not _AUDIO_INPUT.fullmatch(name):
            continue
        if not isinstance(value, dict):
            raise ValueError(f"[ArtThreads] Audio Timeline: invalid settings for {name}")

        try:
            start = float(value.get("start", 0.0))
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError(f"[ArtThreads] Audio Timeline: {name} has an invalid start time") from exc
        if not math.isfinite(start) or start < 0:
            raise ValueError(f"[ArtThreads] Audio Timeline: {name} start must be finite and non-negative")

        kind = value.get("kind", "dialogue")
        if kind not in ("dialogue", "background"):
            raise ValueError(f"[ArtThreads] Audio Timeline: {name} has an unknown track type")

        reference = value.get("reference", 0)
        if isinstance(reference, bool) or reference not in (0, 1, 2):
            raise ValueError(f"[ArtThreads] Audio Timeline: {name} reference must be 0, 1, or 2")

        tracks[name] = {"start": start, "kind": kind, "reference": reference}

    return tracks


def _validated_waveform(audio: Any, name: str) -> tuple[torch.Tensor, int]:
    if not isinstance(audio, dict):
        raise ValueError(f"[ArtThreads] Audio Timeline: {name} is not connected to an AUDIO output")

    waveform = audio.get("waveform")
    sample_rate = audio.get("sample_rate")
    if not isinstance(waveform, torch.Tensor) or sample_rate is None:
        raise ValueError(f"[ArtThreads] Audio Timeline: {name} is missing waveform or sample rate")

    if waveform.ndim == 2:
        waveform = waveform.unsqueeze(0)
    if waveform.ndim != 3 or waveform.shape[0] != 1:
        raise ValueError(f"[ArtThreads] Audio Timeline: {name} must contain one audio batch")
    if waveform.shape[1] not in (1, 2) or waveform.shape[-1] == 0:
        raise ValueError(f"[ArtThreads] Audio Timeline: {name} must be non-empty mono or stereo audio")

    try:
        sample_rate = int(sample_rate)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"[ArtThreads] Audio Timeline: {name} has an invalid sample rate") from exc
    if sample_rate <= 0:
        raise ValueError(f"[ArtThreads] Audio Timeline: {name} has an invalid sample rate")

    return waveform.to(dtype=torch.float32), sample_rate


def _to_timeline_rate(waveform: torch.Tensor, sample_rate: int) -> torch.Tensor:
    if sample_rate == TIMELINE_SAMPLE_RATE:
        return waveform
    return torchaudio.functional.resample(waveform, sample_rate, TIMELINE_SAMPLE_RATE)


def _match_channels(waveform: torch.Tensor, channels: int) -> torch.Tensor:
    current = waveform.shape[1]
    if current == channels:
        return waveform
    if current == 1 and channels == 2:
        return waveform.repeat(1, 2, 1)
    if current == 2 and channels == 1:
        return waveform.mean(dim=1, keepdim=True)
    raise ValueError("[ArtThreads] Audio Timeline: could not match audio channels")


def mix_audio_timeline(
    inputs: list[dict[str, Any]],
    duration_seconds: float,
) -> tuple[dict[str, Any], dict[str, Any] | None, dict[str, Any] | None]:
    try:
        duration_seconds = float(duration_seconds)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError("[ArtThreads] Audio Timeline: scene duration must be a number") from exc
    if not math.isfinite(duration_seconds) or duration_seconds <= 0:
        raise ValueError("[ArtThreads] Audio Timeline: scene duration must be positive and finite")
    if duration_seconds > MAX_SCENE_SECONDS:
        raise ValueError(
            f"[ArtThreads] Audio Timeline: H3 scene duration cannot exceed {MAX_SCENE_SECONDS:g} seconds"
        )

    if not inputs:
        raise ValueError("[ArtThreads] Audio Timeline: connect at least one audio track")

    target_samples = round(duration_seconds * TIMELINE_SAMPLE_RATE)
    prepared = []
    reference_tracks: dict[int, dict[str, Any]] = {}
    dialogue_intervals = []
    channels = 1

    for item in inputs:
        name = item["name"]
        waveform, sample_rate = _validated_waveform(item.get("audio"), name)
        waveform = _to_timeline_rate(waveform, sample_rate)
        clip_samples = waveform.shape[-1]
        start = float(item["start"])
        start_sample = round(start * TIMELINE_SAMPLE_RATE)
        end_sample = start_sample + clip_samples

        if end_sample > target_samples:
            end_seconds = end_sample / TIMELINE_SAMPLE_RATE
            raise ValueError(
                f"[ArtThreads] Audio Timeline: {name} ends at {end_seconds:.2f}s, "
                f"past the {duration_seconds:.2f}s scene boundary. Move the clip earlier "
                "or increase 10. Duration."
            )

        kind = item.get("kind", "dialogue")
        if kind == "dialogue":
            dialogue_intervals.append((start_sample, end_sample, name))

        reference = item.get("reference", 0)
        if reference:
            if reference in reference_tracks:
                raise ValueError(
                    f"[ArtThreads] Audio Timeline: choose only one track for Voice Reference {reference}"
                )
            clip_seconds = clip_samples / TIMELINE_SAMPLE_RATE
            if clip_seconds > MAX_REFERENCE_SECONDS:
                raise ValueError(
                    f"[ArtThreads] Audio Timeline: {name} is longer than "
                    f"{MAX_REFERENCE_SECONDS:g}s and cannot be used as an H3 voice reference"
                )
            reference_tracks[reference] = {
                "waveform": waveform,
                "sample_rate": TIMELINE_SAMPLE_RATE,
            }

        channels = max(channels, waveform.shape[1])
        prepared.append((name, waveform, start_sample, end_sample))

    dialogue_intervals.sort()
    for previous, current in zip(dialogue_intervals, dialogue_intervals[1:]):
        if current[0] < previous[1]:
            raise ValueError(
                f"[ArtThreads] Audio Timeline: dialogue tracks {previous[2]} and {current[2]} "
                "overlap. Move one clip so only one speaker is active at a time."
            )

    mixed = torch.zeros((1, channels, target_samples), dtype=torch.float32)
    for _name, waveform, start_sample, end_sample in prepared:
        clip = _match_channels(waveform, channels)
        mixed[..., start_sample:end_sample] += clip

    peak = mixed.abs().max().item()
    if peak > 1.0:
        mixed /= peak

    master = {"waveform": mixed, "sample_rate": TIMELINE_SAMPLE_RATE}
    return master, reference_tracks.get(1), reference_tracks.get(2)
