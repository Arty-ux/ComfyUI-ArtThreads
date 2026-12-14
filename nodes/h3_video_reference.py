from lib.video_reference import prepare_reference_frames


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
        frames, count, width, height, audio = prepare_reference_frames(video, longest_side)
        seconds = count / 24
        if audio is not None:
            samples = round(seconds * audio["sample_rate"])
            waveform = audio["waveform"][..., :samples]
            audio = {**audio, "waveform": waveform} if waveform.shape[-1] else None
        return frames, audio, width, height, frames.shape[0], seconds


NODE_CLASS_MAPPINGS = {"ArtThreadsH3VideoReference": ArtThreadsH3VideoReference}
NODE_DISPLAY_NAME_MAPPINGS = {"ArtThreadsH3VideoReference": "Prepare Blender Video for H3 (ArtThreads)"}
