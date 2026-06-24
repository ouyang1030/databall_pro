# Video Annotation & Tracking Data Analysis Tool

A high-performance desktop application for **Sport Science Video Analysis**, integrating manual event annotation with varying-frequency tracking data (GPS/Optical). Built with **Tauri v2**, **React**, and **Rust**.

![Main Dashboard](docs/userguide/pics/main_dashboard.png)

## Core Functionality

This application is designed to bridge the gap between qualitative video analysis and quantitative tracking data, creating a unified dataset for performance analysis.

### 🎥 Video Annotation (Qualitative)

- **High-Performance Playback**: Frame-accurate seeking, multi-speed playback (0.25x - 2.0x), and instant frame stepping.
- **Custom Coding Schemes**: JSON-based coding schemes (Phases -> Subphases -> Events/Formations) for structured event logging.
- **Timeline Interface**: Visual annotation timeline with drag-and-drop editing, duration adjustments, and keyboard shortcuts.
- **Quick Annotation**: One-key shortcuts for rapid event tagging during playback.

### 🔴 Live Match Capture & Annotation

- **Local & Network Streams**: Connect directly to capture cards/webcams or network stream URLs (RTSP, HTTP).
- **Live Preview & Recording**: Native FFmpeg backend records directly to `.mp4` while providing an ultra-low latency HLS preview stream for the interface.
- **Real-Time Tagging**: Annotate events live as the match unfolds without waiting for the final video file.

### 📍 Tracking Data Integration (Quantitative)

- **Multi-Format Import**: Native support for **Metrica Sports**, **SkillCorner**, and generic CSV tracking data formats.
- **2D Pitch Visualization**: Synchronized 2D tactical view rendering player positions alongside video.
- **Live Tactical Overlays**: On-pitch overlays computed every frame from the coordinates — **Formation detection** (e.g. `4-3-3`, re-detected over a sliding window so it tracks the phase of play), a **Defensive Marking Network** (man / zonal / free with stable team sides), **Convex Hull** team shape & area, **Voronoi** space control, and **velocity trails**. Tactical overlays fade out while the ball is dead and resume on the restart.
- **Automatic Synchronization**: Tools to align video time with tracking data timestamps using visual cues (kickoff, etc.).
- **Physical Metrics**: Real-time calculation of **Velocity**, **Distance Covered**, **Acceleration**, and **Metabolic Power** using a Rust-based backend.

### 📊 Advanced Analysis Tools

- **Player Heatmaps**: Generate 2D Gaussian Kernel Density Estimation (KDE) heatmaps to visualize player positioning hotspots.
  - Configurable bandwidth (smoothing) and date/event filtering.
  - High-resolution export (PNG) and clipboard support.
- **Descriptive Statistics**:
  - **Sunburst Chart**: Visualize the hierarchical distribution of match labels (e.g., Category → Subcategory → Label) with interactive tooltips and proportion breakdowns.
  - **Sankey Diagram**: Trace chronological state transitions and event flows throughout the match to identify tactical patterns and sequential dependencies.
  - Interactive nodes and links with high-resolution export (PNG/SVG) capabilities.
- **Event Distribution**: Plot primary events (`pass`, `shot`, `dribble`, `tackle`) on a schematic pitch, colored by type with per-type frequencies. Events are attributed to the correct team via possession (passes/dribbles) or attacking direction (shots), with Team/Category/Subcategory/Label filters and an interactive legend.
- **Reliability Analysis**: Built-in **Cohen's Kappa** calculator to verify inter-rater reliability between annotators.
- **Data Export**: Export fused datasets (Video Events + Derived Physical Metrics) to CSV/JSON for external analysis (Python/R).

## Technology Stack

| Layer               | Technologies                                                                |
| ------------------- | --------------------------------------------------------------------------- |
| **Frontend**        | React 19, TypeScript, **Shadcn UI**, Zustand, TanStack Query                |
| **Backend**         | **Tauri v2 (Rust)**, **DuckDB** (Analytical SQL), SQLite (Project Metadata) |
| **Visualization**   | **Konva.js** (2D Pitch), Recharts                                           |
| **Data Processing** | Rust-native parsers (CSV/JSON), Polars/ndarray (for performance metrics)    |

## Getting Started

### Prerequisites

- **Node.js**: 20+
- **Rust**: Latest stable
- **OS**: macOS, Windows, or Linux (AppImage)

### Installation & Run

```bash
# 1. Clone the repository
git clone <your-repo>
cd Research

# 2. Install dependencies
npm install

# 3. Run Development Server
#    AI sidecar uses `python3` from PATH by default.  Point at a
#    specific interpreter (e.g. a conda env with onnxruntime/opencv
#    installed) by exporting DATABALLPRO_AI_SIDECAR_PYTHON beforehand:
#    export DATABALLPRO_AI_SIDECAR_PYTHON="/opt/miniconda3/envs/dbp-ai/bin/python"
npm run tauri:dev

# 4. Build Development software
npm run tauri:build
```

### Verification

Run the full test suite (Frontend + Backend) to ensure system stability:

```bash
npm run test:all
```

## Release

```bash
npm run release:prepare v0.1.1
```

## Documentation

- **[User Guide](docs/userguide/userguide.md)**: User guide for workflows (Import, Annotation, Analysis, Export).
- **[Developer Docs](docs/developer/)**: Architecture overview and pattern guides.

## License

MIT
