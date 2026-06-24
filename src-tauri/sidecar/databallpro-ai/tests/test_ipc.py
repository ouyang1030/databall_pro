from __future__ import annotations

import io

from databallpro_ai.ipc import read_frame, write_frame


def test_frame_round_trip() -> None:
    stream = io.BytesIO()
    write_frame(stream, {"op": "handshake", "protocol_version": "0.1.0"})
    stream.seek(0)
    assert read_frame(stream) == {"op": "handshake", "protocol_version": "0.1.0"}


def test_reader_resyncs_after_noise() -> None:
    stream = io.BytesIO(b"noise")
    write_frame(stream, {"op": "bye"})
    stream.seek(0)
    assert read_frame(stream) == {"op": "bye"}
