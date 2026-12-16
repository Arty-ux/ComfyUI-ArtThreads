import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def _load_module(name, rel_path):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel_path)
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(mod)
    return mod


def test_node_mappings():
    pytest.importorskip("torch")
    pkg = _load_module("artthreads_nodes", "nodes/__init__.py")
    NODE_CLASS_MAPPINGS = pkg.NODE_CLASS_MAPPINGS
    NODE_DISPLAY_NAME_MAPPINGS = pkg.NODE_DISPLAY_NAME_MAPPINGS
    expected = {
        "ArtThreadsDuration",
        "ArtThreadsLoadAudio",
        "ArtThreadsAudioTimeline",
        "ArtThreadsLoadVideo",
        "ArtThreadsResampleVideoFrames",
        "ArtThreadsMultiReference",
        "ArtThreadsPromptMentions",
        "ArtThreadsVideoSize",
        "ArtThreadsLongestSide",
        "ArtThreadsMonitor",
        "ArtThreadsRunTimer",
        "ArtThreadsMiniMaxH3ReferenceToImage",
        "ArtThreadsMiniMaxH3ReferenceToImageMaxQuality",
        "ArtThreadsLTXUnpackReferences",
        "ArtThreadsLTXStillLength",
        "ArtThreadsH3VideoReference",
    }
    assert expected == set(NODE_CLASS_MAPPINGS)
    assert expected == set(NODE_DISPLAY_NAME_MAPPINGS)
    assert (
        NODE_DISPLAY_NAME_MAPPINGS["ArtThreadsMiniMaxH3ReferenceToImage"]
        == "Reference to Image ArtThreads"
    )
    assert (
        NODE_DISPLAY_NAME_MAPPINGS["ArtThreadsMiniMaxH3ReferenceToImageMaxQuality"]
        == "Reference to Image Max Quality ArtThreads"
    )
    assert (
        NODE_DISPLAY_NAME_MAPPINGS["ArtThreadsLTXUnpackReferences"]
        == "LTX Unpack References ArtThreads"
    )
    assert (
        NODE_DISPLAY_NAME_MAPPINGS["ArtThreadsLTXStillLength"]
        == "LTX Still Length ArtThreads"
    )


def test_duration_run():
    mod = _load_module("artthreads_duration", "nodes/duration.py")
    ArtThreadsDuration = mod.ArtThreadsDuration

    out = ArtThreadsDuration().run(
        DurationState='{"seconds":5,"fps":24,"step":17,"plus":5,"minFrames":5,"mode":"recipe"}'
    )
    frames, seconds, slice_start, slice_dur, trim_start, trim_dur = out
    assert frames == 124
    assert seconds == 5.0
    assert trim_dur == 5.0
    assert slice_start == 0.0
    assert end_ok(frames, trim_start, trim_dur)


def end_ok(frame_count, trim_start, trim_dur, fps=24.0):
    start = round(trim_start * fps)
    count = max(1, round(trim_dur * fps))
    return start + count <= frame_count


def test_duration_4s_trim_fits_generated_frames():
    """Regression: plain H3 snap of 4s is 107 frames; trim needs padded context."""
    mod = _load_module("artthreads_duration_4s", "nodes/duration.py")
    out = mod.ArtThreadsDuration().run(
        DurationState='{"seconds":4,"fps":24,"step":17,"plus":5,"minFrames":5,"mode":"recipe"}'
    )
    frames, seconds, _ss, _sd, trim_start, trim_dur = out
    assert seconds == 4.0
    assert frames >= 124
    assert end_ok(frames, trim_start, trim_dur)


def test_audio_timeline_accepts_dynamic_audio_inputs_and_duration():
    torch = pytest.importorskip("torch")
    mod = _load_module("artthreads_audio_timeline_node", "nodes/audio_timeline.py")
    node = mod.ArtThreadsAudioTimeline()
    clip = {
        "waveform": torch.full((1, 1, 1600), 0.25, dtype=torch.float32),
        "sample_rate": 32000,
    }
    state = '{"tracks":{"audio_2":{"start":0.5,"kind":"dialogue","reference":0}}}'

    one_second, _ref1, _ref2 = node.run(1.0, state, audio_2=clip)
    two_seconds, _ref1, _ref2 = node.run(2.0, state, audio_2=clip)

    assert one_second["waveform"].shape == (1, 1, 32000)
    assert one_second["waveform"][0, 0, :16000].eq(0).all()
    assert one_second["waveform"][0, 0, 16000].item() == pytest.approx(0.25)
    assert two_seconds["waveform"].shape == (1, 1, 64000)


def test_video_size_run():
    pytest.importorskip("torch")
    mod = _load_module("artthreads_video_size", "nodes/video_size.py")
    ArtThreadsVideoSize = mod.ArtThreadsVideoSize

    w, h, img = ArtThreadsVideoSize().run(
        VideoSizeState='{"size":896,"ratio":"16:9","step":32,"anchor":"center","allow_upscale":true,"resample":"auto"}'
    )
    assert (w, h) == (896, 512)
    assert tuple(img.shape) == (1, 64, 64, 3)


def test_ltx_still_length_run():
    mod = _load_module("artthreads_ltx_still", "nodes/ltx_still_length.py")
    assert mod.DEFAULT_STILL_LENGTH == 9
    assert mod.STILL_LENGTH_OPTIONS == (9, 17, 25)
    assert mod.ArtThreadsLTXStillLength().run() == (9,)
    assert mod.ArtThreadsLTXStillLength().run(frames=17) == (17,)
    with pytest.raises(ValueError, match="still length"):
        mod.ArtThreadsLTXStillLength().run(frames=8)


def test_ltx_unpack_mapping():
    pytest.importorskip("torch")
    import torch

    mod = _load_module("artthreads_ltx_unpack_lib", "lib/ltx_unpack.py")
    t = [torch.zeros(1, 4 + i, 6 + i, 3) for i in range(5)]

    pic1, pic2, pic3, pic4, background = mod.map_refs_to_ltx_slots((t[0],))
    assert pic1 is t[0]
    assert (pic2, pic3, pic4, background) == (None, None, None, None)

    pic1, pic2, pic3, pic4, background = mod.map_refs_to_ltx_slots((t[0], t[1]))
    assert pic1 is t[0]
    assert background is t[1]
    assert (pic2, pic3, pic4) == (None, None, None)

    pic1, pic2, pic3, pic4, background = mod.map_refs_to_ltx_slots(tuple(t))
    assert pic1 is t[0]
    assert pic2 is t[1]
    assert pic3 is t[2]
    assert pic4 is t[3]
    assert background is t[4]

    with pytest.raises(ValueError, match="empty"):
        mod.map_refs_to_ltx_slots(())
