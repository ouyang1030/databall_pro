"""Guards the Python→Rust wire contract for field-track frames.

Rust's `FieldTrackFrame` (src-tauri/src/sidecar/protocol.rs) is
`#[serde(rename_all = "camelCase")]`. If this drifts back to snake_case, every
`field_track_batch` fails to decode ("missing field timeMs") and the whole track
is silently dropped — the overlay never updates."""

from __future__ import annotations

from dataclasses import dataclass

from databallpro_ai.field_tracking import _frame_to_wire


@dataclass
class _FakeResult:
    points_pixel: list
    correspondences: list | None
    confidence: float


# The exact key set Rust's camelCase FieldTrackFrame expects on the wire.
_EXPECTED_KEYS = {"timeMs", "pointsPixel", "correspondences", "confidence"}


def test_frame_to_wire_uses_camelcase_keys():
    res = _FakeResult(
        points_pixel=[[1.0, 2.0], [3.0, 4.0], [5.0, 6.0], [7.0, 8.0]],
        correspondences=[[100.0, 200.0, 0.0, 0.0]],
        confidence=0.91,
    )
    wire = _frame_to_wire(1234, res)
    assert set(wire.keys()) == _EXPECTED_KEYS
    # No stray snake_case keys that the Rust decoder would ignore / reject.
    assert "time_ms" not in wire
    assert "points_pixel" not in wire
    assert wire["timeMs"] == 1234
    assert wire["pointsPixel"] == [[1.0, 2.0], [3.0, 4.0], [5.0, 6.0], [7.0, 8.0]]
    assert wire["confidence"] == 0.91


def test_frame_to_wire_none_correspondences():
    res = _FakeResult(
        points_pixel=[[0.0, 0.0]] * 4,
        correspondences=None,
        confidence=0.5,
    )
    wire = _frame_to_wire(0, res)
    assert wire["correspondences"] is None
    assert set(wire.keys()) == _EXPECTED_KEYS
