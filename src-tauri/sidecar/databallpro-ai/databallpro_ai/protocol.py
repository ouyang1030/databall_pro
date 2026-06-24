"""Protocol constants for Rust <-> Python IPC."""

from __future__ import annotations

from dataclasses import dataclass

from databallpro_ai import PROTOCOL_VERSION, __version__


@dataclass(frozen=True)
class Capability:
    name: str


CAPABILITIES = [
    Capability("handshake"),
    Capability("queue"),
    Capability("progress"),
    Capability("scene_cut"),
]


def handshake_ack() -> dict[str, object]:
    return {
        "op": "handshake_ack",
        "sidecar_version": __version__,
        "protocol_version": PROTOCOL_VERSION,
        "capabilities": [cap.name for cap in CAPABILITIES],
    }


def error(message: str, recoverable: bool = True, job_id: str | None = None) -> dict[str, object]:
    return {
        "op": "error",
        "job_id": job_id,
        "message": message,
        "recoverable": recoverable,
    }


def scene_cut_result(request_id: str, cuts: list[float]) -> dict[str, object]:
    return {
        "op": "scene_cut_result",
        "request_id": request_id,
        "cuts": cuts,
    }


def job_complete(job_id: str, total_frames: int) -> dict[str, object]:
    return {
        "op": "job_complete",
        "job_id": job_id,
        "total_frames": total_frames,
    }
