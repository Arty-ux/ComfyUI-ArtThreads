from __future__ import annotations

import re
from typing import Any

from lib.audio_timeline import mix_audio_timeline, parse_timeline_state

HIDDEN_INPUT = "AudioTimelineState"
_AUDIO_INPUT = re.compile(r"^audio_(\d+)$")


class ArtThreadsAudioTimeline:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "duration_seconds": ("FLOAT", {
                    "forceInput": True,
                    "tooltip": "Connect the seconds output of Duration ArtThreads.",
                }),
            },
            "optional": {
                "audio_1": ("AUDIO",),
            },
            "hidden": {HIDDEN_INPUT: ("STRING", {"default": "{}"})},
        }

    RETURN_TYPES = ("AUDIO", "AUDIO", "AUDIO")
    RETURN_NAMES = ("source_audio", "voice_reference_1", "voice_reference_2")
    FUNCTION = "run"
    CATEGORY = "ArtThreads/Audio"

    def run(
        self,
        duration_seconds: float,
        AudioTimelineState: str = "{}",
        **kwargs: Any,
    ):
        track_settings = parse_timeline_state(AudioTimelineState)
        inputs = []
        for name, audio in kwargs.items():
            if not _AUDIO_INPUT.fullmatch(name) or audio is None:
                continue
            settings = track_settings.get(name, {})
            inputs.append({
                "name": name,
                "audio": audio,
                "start": settings.get("start", 0.0),
                "kind": settings.get("kind", "dialogue"),
                "reference": settings.get("reference", 0),
            })

        return mix_audio_timeline(inputs, duration_seconds)


NODE_CLASS_MAPPINGS = {"ArtThreadsAudioTimeline": ArtThreadsAudioTimeline}
NODE_DISPLAY_NAME_MAPPINGS = {"ArtThreadsAudioTimeline": "Audio Timeline ArtThreads"}
