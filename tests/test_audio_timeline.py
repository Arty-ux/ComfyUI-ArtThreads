import importlib.util
from pathlib import Path

import pytest

torch = pytest.importorskip("torch")

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "artthreads_audio_timeline",
    ROOT / "lib" / "audio_timeline.py",
)
audio_timeline = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(audio_timeline)


def audio(values, sample_rate=32000):
    return {
        "waveform": torch.tensor(values, dtype=torch.float32).reshape(1, 1, -1),
        "sample_rate": sample_rate,
    }


def track(name, values, start, kind="dialogue", reference=0, sample_rate=32000):
    return {
        "name": name,
        "audio": audio(values, sample_rate),
        "start": start,
        "kind": kind,
        "reference": reference,
    }


def test_mix_places_tracks_and_keeps_silent_gaps():
    master, _ref1, _ref2 = audio_timeline.mix_audio_timeline(
        [track("audio_1", [0.25, 0.25], 0), track("audio_2", [0.5], 0.5)],
        1.0,
    )

    assert master["sample_rate"] == 32000
    assert master["waveform"].shape == (1, 1, 32000)
    assert torch.allclose(master["waveform"][0, 0, :2], torch.tensor([0.25, 0.25]))
    assert master["waveform"][0, 0, 2:16000].eq(0).all()
    assert master["waveform"][0, 0, 16000].item() == pytest.approx(0.5)


def test_dialogue_overlap_is_rejected_but_background_can_overlap():
    with pytest.raises(ValueError, match="overlap"):
        audio_timeline.mix_audio_timeline(
            [track("audio_1", [0.25] * 3200, 0), track("audio_2", [0.25] * 3200, 0.05)],
            1.0,
        )

    master, _ref1, _ref2 = audio_timeline.mix_audio_timeline(
        [
            track("audio_1", [0.25] * 3200, 0),
            track("audio_2", [0.25] * 3200, 0.05, kind="background"),
        ],
        1.0,
    )
    assert master["waveform"][0, 0, 1600].item() == pytest.approx(0.5)


def test_voice_references_return_the_unshifted_source_clip():
    master, ref1, ref2 = audio_timeline.mix_audio_timeline(
        [
            track("audio_1", [0.1] * 100, 1.0, reference=1),
            track("audio_2", [0.2] * 100, 2.0, reference=2),
        ],
        3.0,
    )

    assert master["waveform"].shape[-1] == 3 * 32000
    assert ref1["waveform"].shape[-1] == 100
    assert ref1["waveform"][0, 0, 0].item() == pytest.approx(0.1)
    assert ref2["waveform"][0, 0, 0].item() == pytest.approx(0.2)


def test_audio_with_a_different_sample_rate_is_resampled_to_timeline_rate():
    master, _ref1, _ref2 = audio_timeline.mix_audio_timeline(
        [track("audio_1", [0.1] * 16000, 0, sample_rate=16000)],
        1.0,
    )

    assert master["sample_rate"] == 32000
    assert master["waveform"].shape == (1, 1, 32000)
    assert master["waveform"].mean().item() == pytest.approx(0.1, abs=0.01)


def test_track_past_duration_is_rejected_instead_of_truncated():
    with pytest.raises(ValueError, match="past the .*scene boundary"):
        audio_timeline.mix_audio_timeline(
            [track("audio_1", [0.1] * 32001, 0)],
            1.0,
        )


def test_timeline_state_rejects_bad_reference_slot():
    with pytest.raises(ValueError, match="reference must be"):
        audio_timeline.parse_timeline_state('{"tracks":{"audio_1":{"reference":3}}}')
