import math

import torch


class ArtThreadsH3VideoReference:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "video": ("VIDEO",),
                "longest_side": ("INT", {"default": 768, "min": 256, "max": 1344, "step": 32}),
            }
        }

    RETURN_TYPES = ("IMAGE", "AUDIO", "INT", "INT", "INT", "FLOAT")
    RETURN_NAMES = ("reference_frames", "source_audio", "width", "height", "h3_frames", "seconds")
    FUNCTION = "prepare"
    CATEGORY = "ArtThreads/Video"

    def prepare(self, video, longest_side):
        import comfy.utils

        target_fps = 24
        if float(video.get_duration()) > 15.05:
            raise ValueError("Use a single Blender shot of up to 15 seconds.")
        components = video.get_components()
        source = components.images
        fps = float(components.frame_rate)
        if not math.isfinite(fps) or fps <= 0:
            raise ValueError("The Blender video must have a valid frame rate.")
        count = round(source.shape[0] * target_fps / fps)
        if not 5 <= count <= 360:
            raise ValueError("Use a Blender shot between 5 frames at 24 FPS and 15 seconds.")

        # Round up to the H3 frame grid and repeat the last frame for padding.
        h3_frames = ((count - 5 + 16) // 17) * 17 + 5
        indices = torch.arange(h3_frames, device=source.device).clamp_max(count - 1)
        indices = (indices * (fps / target_fps)).round().long().clamp_max(source.shape[0] - 1)
        height, width = source.shape[1:3]
        scale = longest_side / max(width, height)
        width = max(32, round(width * scale / 32) * 32)
        height = max(32, round(height * scale / 32) * 32)

        # Resize in batches to avoid copying an entire 4K clip at once.
        batches = []
        for batch in indices.split(16):
            frames = source.index_select(0, batch)[..., :3].movedim(-1, 1)
            batches.append(comfy.utils.common_upscale(frames, width, height, "bilinear", "center").movedim(1, -1))
        seconds = count / target_fps
        audio = components.audio
        if audio is not None:
            samples = round(seconds * audio["sample_rate"])
            waveform = audio["waveform"][..., :samples]
            audio = {**audio, "waveform": waveform} if waveform.shape[-1] else None
        return torch.cat(batches), audio, width, height, h3_frames, seconds


NODE_CLASS_MAPPINGS = {"ArtThreadsH3VideoReference": ArtThreadsH3VideoReference}
NODE_DISPLAY_NAME_MAPPINGS = {"ArtThreadsH3VideoReference": "Prepare Blender Video for H3 (ArtThreads)"}
