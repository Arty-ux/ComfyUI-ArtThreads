from __future__ import annotations

import json
import math
import os

import folder_paths
import torch
from comfy_api.latest import InputImpl

from lib.path_guard import is_path_under, rel_is_rooted
from lib.timing_plan import align_frame_count
from lib.video_reference import prepare_reference_frames

HIDDEN_INPUT = "LoadVideoState"
REFERENCE_FPS = 24
MAX_REFERENCE_SECONDS = 15


def _state(raw):
    try:
        state = json.loads(raw or "{}")
    except (TypeError, ValueError):
        return {}
    return state if isinstance(state, dict) else {}


def _seconds(value, default):
    try:
        value = float(value)
    except (TypeError, ValueError):
        return default
    return max(0.0, value) if math.isfinite(value) else default


def _resolve(name):
    if not isinstance(name, str) or not name or rel_is_rooted(name):
        return None
    root = folder_paths.get_input_directory()
    path = os.path.join(root, name)
    return path if is_path_under(path, root) and os.path.isfile(path) else None


class ArtThreadsLoadVideo:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {},
            "optional": {
                "seconds": ("FLOAT", {
                    "forceInput": True,
                    "tooltip": "Use Duration ArtThreads seconds for the reference length, or choose a length on this node.",
                }),
            },
            "hidden": {HIDDEN_INPUT: ("STRING", {"default": "{}"})},
        }

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("reference_frames",)
    FUNCTION = "run"
    CATEGORY = "ArtThreads/Video"

    @classmethod
    def IS_CHANGED(cls, seconds=None, **kwargs):
        state = _state(kwargs.get(HIDDEN_INPUT))
        path = _resolve(state.get("file")) if state.get("enabled", True) else None
        if path is None:
            return ""
        try:
            stat = os.stat(path)
        except OSError:
            return ""
        return f"{stat.st_mtime_ns}:{stat.st_size}"

    def run(self, seconds=None, **kwargs):
        state = _state(kwargs.get(HIDDEN_INPUT))
        name = state.get("file")
        if not name or not state.get("enabled", True):
            return (None,)

        path = _resolve(name)
        if path is None:
            raise ValueError(f"[ArtThreads] Load Video: {name!r} was not found in ComfyUI's input folder.")

        video = InputImpl.VideoFromFile(path)
        start = _seconds(state.get("start"), 0.0)
        available = float(video.get_duration()) - start
        if available <= 0:
            raise ValueError(f"[ArtThreads] Load Video: start {start:.3f}s is past the end of {name!r}.")
        manual = state.get("whenUnwired") == "length"
        requested = _seconds(seconds, 0.0) if seconds is not None else (
            _seconds(state.get("length"), 5.0) if manual else available
        )
        requested = min(requested or available, MAX_REFERENCE_SECONDS)
        take = min(requested, available)
        if seconds is not None and manual and requested >= available - 0.01:
            take = min(take, _seconds(state.get("length"), take) or take)

        trimmed = video.as_trimmed(start, take, strict_duration=False)
        longest_side = max(256, min(1344, round(_seconds(state.get("longestSide"), 768))))
        frames, count, _, _, _ = prepare_reference_frames(trimmed, longest_side)
        mode = state.get("whenShort", "available")
        target = max(count, round(requested * REFERENCE_FPS)) if mode in {"hold", "loop"} else count
        if target > count:
            indices = torch.arange(align_frame_count(target), device=frames.device).clamp_max(target - 1)
            indices = indices.remainder(count) if mode == "loop" else indices.clamp_max(count - 1)
            frames = frames.index_select(0, indices)

        return {
            "ui": {"artthreads_load_video": [{
                "start": start,
                "length": count / REFERENCE_FPS,
                "reference_length": target / REFERENCE_FPS,
                "frames": frames.shape[0],
            }]},
            "result": (frames,),
        }


class ArtThreadsResampleVideoFrames:
    @classmethod
    def INPUT_TYPES(cls):
        rate = ("FLOAT", {"min": 1.0, "max": 120.0, "step": 0.001})
        return {
            "required": {
                "images": ("IMAGE",),
                "source_fps": (rate[0], {**rate[1], "default": 24.0}),
                "target_fps": (rate[0], {**rate[1], "default": 25.0}),
            },
        }

    RETURN_TYPES = ("IMAGE", "FLOAT")
    RETURN_NAMES = ("images", "seconds")
    FUNCTION = "run"
    CATEGORY = "ArtThreads/Video"

    def run(self, images, source_fps, target_fps):
        seconds = images.shape[0] / source_fps
        if source_fps == target_fps:
            return images, seconds
        count = max(1, round(seconds * target_fps))
        indices = torch.arange(count, device=images.device)
        indices = (indices * (source_fps / target_fps)).round().long().clamp_max(images.shape[0] - 1)
        return images.index_select(0, indices), seconds


NODE_CLASS_MAPPINGS = {
    "ArtThreadsLoadVideo": ArtThreadsLoadVideo,
    "ArtThreadsResampleVideoFrames": ArtThreadsResampleVideoFrames,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "ArtThreadsLoadVideo": "Load Video ArtThreads",
    "ArtThreadsResampleVideoFrames": "Resample Video Frames ArtThreads",
}
