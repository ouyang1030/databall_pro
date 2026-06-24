# Databallpro AI Sidecar

Python sidecar for Epic 4 AI tracking. Sprint 1 only provides the bootstrap,
stdout isolation, parent watchdog, and MessagePack IPC handshake. Detection and
tracking backends land in later sprints.

License note: the Epic 4 revision forbids GPL/AGPL runtime dependencies. The
detector path is RF-DETR / Apache-2.0 by default; `roboflow-sports` is not used.

## Development Launch

The production app resolves the bundled `binaries/ai-sidecar` executable. For
local Python iteration, point Rust at this module directory instead:

```sh
export DATABALLPRO_AI_SIDECAR_MODULE_DIR="$PWD/src-tauri/sidecar/databallpro-ai"
export DATABALLPRO_AI_SIDECAR_PYTHON="python3"
```

`DATABALLPRO_AI_SIDECAR_PYTHON` is optional and defaults to `python3`. If
`DATABALLPRO_AI_SIDECAR` is set, it takes priority and is executed directly as a
binary sidecar.
