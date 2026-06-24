"""Length-prefixed MessagePack framing for the sidecar."""

from __future__ import annotations

import struct
from typing import BinaryIO, Any

import msgpack

MAGIC = b"\xAB\xCD"
MAX_FRAME_BYTES = 16 * 1024 * 1024


def read_frame(stream: BinaryIO) -> dict[str, Any] | None:
    first = stream.read(1)
    if first == b"":
        return None
    window = first
    while True:
        nxt = stream.read(1)
        if nxt == b"":
            return None
        window = (window + nxt)[-2:]
        if window == MAGIC:
            break

    raw_len = stream.read(4)
    if len(raw_len) < 4:
        return None
    (size,) = struct.unpack("<I", raw_len)
    if size == 0 or size > MAX_FRAME_BYTES:
        raise ValueError(f"invalid sidecar frame length: {size}")
    payload = stream.read(size)
    if len(payload) < size:
        return None
    return msgpack.unpackb(payload, raw=False)


def write_frame(stream: BinaryIO, message: dict[str, Any]) -> None:
    payload = msgpack.packb(message, use_bin_type=True)
    if len(payload) > MAX_FRAME_BYTES:
        raise ValueError(f"sidecar frame too large: {len(payload)}")
    stream.write(MAGIC)
    stream.write(struct.pack("<I", len(payload)))
    stream.write(payload)
    stream.flush()
