# FFmpeg Runtime

DataballPro starts the FFmpeg program; it does not link its libraries. The app takes the
first of these that runs:

1. `DATABALLPRO_FFMPEG`, for development and tests. If it is set, nothing else is tried.
2. The FFmpeg in the installer (`src-tauri/resources/bin`).
3. An installed FFmpeg in the usual places, then in `PATH`.

At startup, `-version` and `-encoders` are read once and kept. The log then names source,
version and encoders. A listed encoder may still fail, because driver or hardware is
missing; only the job shows that.

| Code in `src-tauri/src/commands/` | Does                                                         | Leaves to others                       |
| --------------------------------- | ------------------------------------------------------------ | -------------------------------------- |
| `ffmpeg_runtime.rs`               | Finds FFmpeg and reads version and encoders                  | Codecs, filters, retries               |
| `ffmpeg_encoder.rs`               | Which encoders to try, with their settings                   | Starting FFmpeg, publishing the result |
| `live/source.rs`                  | Kind of address, YouTube streams                             | State of the capture                   |
| `live/ffmpeg.rs`                  | Input settings, error output, waiting for the first segment  | Which headers an input may carry       |
| `live/hls_server.rs`              | Local server and proxy for HLS                               | FFmpeg's life                          |
| `live.rs`                         | Commands and state: start, stop, watchdog, finishing the MP4 | Finding FFmpeg, encoder settings       |

## Who may hold the user's session

The Web Player finds a stream on a page the user is logged in to, and collects
`User-Agent`, `Referer` and `Cookie`. Any script on that page can report an address, so the
cookie is only the one that the browser itself would send to that address
(`scoped_cookie_header` in `web_player.rs`). Otherwise a script could name its own server
and receive the user's session.

`resolve_network_source` in `live.rs` is the one place that decides who gets what:

| Client                      | Fetches                                             | Carries                                       |
| --------------------------- | --------------------------------------------------- | --------------------------------------------- |
| The proxy (`hls_server.rs`) | Playlists, segments and keys of the stream's origin | Everything collected                          |
| FFmpeg                      | What the playlist names on other hosts              | `User-Agent`, and the origin of the `Referer` |

- FFmpeg gets less because its header options hold for the whole input, and a playlist can
  name any host. This also holds for `http(s)` inputs without the proxy, such as DASH.
- `ffmpeg_safe_headers` lists what is allowed, so a header that is collected later stays in
  the proxy. The `Referer` is shortened and not dropped, because some hosts check it.
- The proxy fetches from the stream's origin only. Otherwise anyone with its token could
  reach the user's network through it. It answers a redirect to another host with an error.
- The proxy rewrites **every** address in a playlist, also those in tags such as
  `EXT-X-KEY` and `EXT-X-MAP`. A relative one would point to the local server, and encrypted
  and fMP4 streams would fail.
- Proxied addresses keep their extension, because FFmpeg refuses segments with an unknown
  one.
- `validate_stream_url` allows `http(s)`, `rtsp(s)` and `rtmp(s)`, for the Web Player, the
  preview and the capture.

FFmpeg prints its input address in errors, so its output is
[cleaned](./logging.md#what-must-not-be-in-the-log) before it is kept.

## Ending FFmpeg

**No FFmpeg may outlive the app.** It would hold the camera and go on writing.

A capture is asked to finish with `SIGTERM`, or `q` on Windows. FFmpeg then writes the index of
the MP4 (`moov`) and closes the file. After 10 to 12 seconds it is killed and the file is
repaired. Never send a capture `SIGKILL` first as it leaves a file that no player opens.

| The app ends by                          | FFmpeg is stopped in                                             |
| ---------------------------------------- | ---------------------------------------------------------------- |
| Closing the project or the main window   | `stop_capture_session`, `force_stop`                             |
| Quitting                                 | `RunEvent::ExitRequested` in `lib.rs`                            |
| `Cmd + Q` on macOS, which skips that     | Our copy of `tao` signals capture, preview and range exports     |
| An update on Windows, which skips it too | `AboutDialog`, before the installer starts, for the capture only |

On Windows, download the update first. Before launching the installer, ask the capture
backend to stop even if the UI looks idle. Only a successful reply (including no active
session) clears the recording controls and allows installation. If the stop fails or the
reply is lost, the update stops and a retry asks again. macOS and Linux keep recording
during installation and stop on the user's restart request.

Range exports register the caller's window label and job ID before entering the blocking
pool. Stop finishes the current cut. Window destruction cancels only that window's jobs,
so reopening the main window on macOS can start new exports. `ExitRequested` and `Exit`
cancel all jobs and close registration. On Cmd+Q the macOS delegate sets an atomic flag.
Both quit paths allow up to about a second for cleanup.

Each worker drains stderr and checks for forced cancellation during probes, cuts, validation
and concatenation. It kills and waits for its own child, then removes the working directory
and partial output. Publication holds the job's stop lock across the final check and rename.
A crash can leave a hidden temporary sibling beside the destination. The startup scratch
sweep covers abandoned cut directories, but does not scan user folders for partial files.

If the app crashes, none of this runs:

| System  | Then                                                                                                        |
| ------- | ----------------------------------------------------------------------------------------------------------- |
| Linux   | The kernel sends `SIGTERM` (`tie_to_host`, `spawn_tied`)                                                    |
| Windows | FFmpeg is in a job object that ends with the app (`spawn_tied`)                                             |
| macOS   | `live-ffmpeg.pids` names the running capture and preview, and the next start of the app asks them to finish |

When you start FFmpeg:

- If FFmpeg runs on after your function returns, as a capture does, use `spawn_tied`. Linux
  ends a tied program with the **thread** that started it, and the threads that run commands
  end after ten idle seconds.
- If your function waits for FFmpeg, `tied_command` is enough. With Tokio, use
  `tie_to_host_tokio` and, after the start, `tie_tokio_child_to_host`, and set
  `kill_on_drop(true)`.
- Never put the app itself into the job object: the updater's installer would end with it.
- If it writes to a temporary file, remove what an interruption leaves behind, as
  `sweep_proxy_temp_files` does, but only while no other job may still be writing one.
- A stop that arrives during a start must cancel the start (`startup_cancelled`).

## Checking shutdown on a release build

The release workflow runs the Rust media tests with each platform's packaged FFmpeg.
The range export test waits for a real child to open its progress file, then signals
shutdown. The macOS test sets the delegate's flag in an isolated process. The About
dialog tests simulate the installer and both successful and failed stop requests.

For desktop verification, use a disposable clip and a destination containing a known
earlier export. Record the child PID, destination checksum and temporary paths. Repeat
during a long cut and during concatenation. After cancellation the PID must disappear,
temporary files must be gone and the checksum must match.

| Platform | Action                                                                             | Additional check                                                                                              |
| -------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| macOS    | Close the main window with another window open, reopen, then quit with Cmd+Q.      | Reopening permits a fresh export. Quitting releases capture and preview as well as range exports.             |
| Windows  | Exit during export. Separately try an update while recording in a test install.    | A failed stop blocks installation. On success the completed recording opens and seeks through its last frame. |
| Linux    | Exit during export. Separately restart after installing an update while recording. | Recording continues until restart, then the old session releases its devices and the MP4 opens.               |

## Encoders

| System  | Tried in this order                        |
| ------- | ------------------------------------------ |
| macOS   | VideoToolbox, libx264                      |
| Windows | NVENC, AMF, QSV, Media Foundation, libx264 |
| Linux   | NVENC, QSV, libx264                        |

The FFmpeg we ship has VideoToolbox on macOS, NVENC (NVIDIA) and QSV (Intel) on Windows,
NVENC on Linux, and libx264 everywhere. The others count when an FFmpeg that has them is in
use. NVENC and QSV themselves are in the graphics driver: without the card or the driver they
fail at once, and the next encoder is tried. NVENC needs driver 471.41 on Windows and
470.57.02 on Linux, or newer.

What happens when an encoder fails depends on the job:

- **Pitch animation, playback copies, exact cuts** start again with the next encoder. The
  result is published only when it is complete.
- **Drawings in the video.** The pictures are sent one by one and not kept, so the first one
  is used to try the encoders. After that the choice is fixed, and a failure ends the
  export.
- **Capture from a camera** uses only VideoToolbox and libx264, because a capture cannot be
  repeated and the others were never tried with a camera. It accepts an encoder once the first
  one-second segment is ready. Before the next try, FFmpeg is ended, the camera released and
  the unfinished files deleted. A running capture never changes its encoder.
- **Capture from a network** copies the picture as it is.

## HDR video

Many phones record HDR. Few screens show it properly, and drawings have normal colours, so
everything the app makes from it is normal video (BT.709): cuts, playback copies, exports, and
the pictures for player detection. The original stays as it is.

- `inference/video.rs` knows HDR by its transfer tag, PQ or HLG. `VideoProbe::hdr_to_bt709` is
  then the filter that converts it, and `None` for normal video. Every job that reads the
  picture of a user's video has to apply it.
- The filter sets the tags of the file first. Some files have them only in the container, and
  their pictures arrive without them.
- It needs FFmpeg 8 or later. With an older one the job fails, and never writes wrong colours.
  The tests for it do nothing there: `ci.yml` leaves them out, `build-ffmpeg.yml` runs them.
- Version 8.0 converts, but too bright. The tests pass from 8.1 on.

## Drawings with an older FFmpeg

We ship FFmpeg 9. With an installed one older than 8.1, drawings on an HD clip can be slightly off
in colour, and on a Matroska clip with sound they lie one picture early. The tests for both do
nothing before version 8, like those for HDR.

## Live capture

FFmpeg writes the recording (MP4) and the live view (HLS) at the same time. The path is
checked first, and FFmpeg runs with `-n`, so it can never overwrite a recording.

**When FFmpeg stops by itself**, the watchdog repairs the file and sends
`live-capture-interrupted`; the frontend connects again. If the source has ended normally, it
sends `live-capture-ended`, and the frontend stops.

**After a reconnect**, the capture goes on in `<name>_partN.mp4`. Stopping joins the parts
into the first file without encoding. If finalization fails, the recording controls
stay available. A failed join lists the part paths and keeps the original files for a
retry. Forced shutdown leaves unjoined parts beside the first.

**Stopping** also ends the local server and forgets the collected headers. Folders that a
crash left behind (`dbp_live_*`) are removed at the next start.

On Linux, sound is recorded only if FFmpeg knows PulseAudio. Ours does not.

## The FFmpeg we ship

`config/ffmpeg-release-policy.json` fixes the version, the sources of FFmpeg and of
everything built into it with their hashes, the parts that must be in the result, and the
libraries that may stay dynamic. The workflow
`build-ffmpeg.yml` builds it on macOS arm64, Windows x64 and Linux x64 with
`scripts/build-ffmpeg-release.sh`. It checks the signature against the key in
`config/ffmpeg-devel.asc`, checks the result, and runs the tests with it. Everything apart
from system libraries is linked statically.

To check a binary yourself:

```bash
npm run verify:ffmpeg -- --path /absolute/path/to/ffmpeg
```

FFmpeg and x264 are under the GPL, so each release also carries their sources and licences.
See [releases.md](./releases.md).
