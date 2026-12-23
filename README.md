# Databallpro

A desktop app for football video analysis. Tag events, draw on clips, and read the
match's tracking data next to the video. For macOS, Windows and Linux.

![The workspace with video, 2D pitch, timeline and annotation details](docs-site/src/assets/main_dashboard.png)

## Features

- **Annotate** with your own buttons and shortcuts, add qualifiers and teams, and
  replay the clips behind any number.
- **Import tracking data**: TRACAB with Opta F24, TGV with Opta Match XML, FIFA EFI,
  and CSV. The 2D pitch follows the video and shows trails, space control, team
  shape, formations and marking.
- **Draw** arrows, halos, zones and player tags that follow a player or appear in a
  freeze frame, and export them in the video.
- **Analyse** passes, running and positions by match context, compare periods and
  players, and check agreement between coders.
- **Record live** from a web player, a stream or a capture device, and annotate while
  it runs.
- **Export** annotations, events and tracking data as CSV or JSON, or your clips as
  one MP4.

## Download

Get the installer from the
[latest release](https://github.com/ouyang1030/DataballPro/releases/latest):

| System                | File                                            |
| --------------------- | ----------------------------------------------- |
| Windows               | `x64-setup.exe`, or the MSI for managed devices |
| macOS (Apple silicon) | `.dmg`                                          |
| Linux                 | `.AppImage`                                     |

The [Help Center](https://ouyang1030.github.io/DataballPro/) explains how to use the
app, in English, German and Chinese.

## Development

You need Node.js 24, Rust and FFmpeg. `rust-toolchain.toml` pins the Rust version.

```bash
git clone https://github.com/ouyang1030/databall_pro.git
cd databall_pro
npm install
npm run tauri:dev    # run the app
npm run check:all    # types, lint and formatting
npm run test:all     # frontend and Rust tests
npm run tauri:build  # installer; needs the release models and FFmpeg
```

Built with Tauri v2 and Rust (SQLite, DuckDB, FFmpeg, ONNX Runtime), and React 19
with TypeScript (Zustand, Tailwind, shadcn/ui, Konva, Recharts).

- [Developer docs](docs/developer/README.md): architecture and patterns
- [Releases](docs/developer/releases.md): how to publish a version
- [Help Center source](docs-site/README.md)

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md): free for research, teaching and other
noncommercial use. Commercial use needs a separate licence.
