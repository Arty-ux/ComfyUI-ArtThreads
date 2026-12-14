import math

import torch
import comfy.utils

from lib.timing_plan import align_frame_count


def prepare_reference_frames(video, longest_side):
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
    h3_frames = align_frame_count(count)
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
    return torch.cat(batches), count, width, height, components.audio
