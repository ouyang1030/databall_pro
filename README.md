# Video Annotation & Tracking Data Analysis Tool

A high-performance desktop application for **Sport Science Video Analysis**, integrating manual event annotation with varying-frequency tracking data (GPS/Optical). Built with **Tauri v2**, **React**, and **Rust**.

![Main Dashboard](docs-site/src/assets/main_dashboard.png)

## Core Functionality

This application is designed to bridge the gap between qualitative video analysis and quantitative tracking data, creating a unified dataset for performance analysis.

### 🎥 Video Annotation (Qualitative)

- **High-Performance Playback**: Frame-accurate seeking, multi-speed playback (0.25x - 2.0x), and instant frame stepping.
- **Custom Coding Schemes**: JSON-based coding schemes (Phases -> Subphases -> Events/Formations) for structured event logging.
- **Timeline Interface**: Visual annotation timeline with drag-and-drop editing, duration adjustments, and keyboard shortcuts.
- **Quick Annotation**: One-key shortcuts for rapid event tagging during playback.

### ✏️ Telestration

- **Broadcast Analysis Graphics**: Draw arrows, halos, linked rings, zones, formations, man-marking, vision cones, measurements, text, and timers; bind supported effects to AI-tracked players, create freeze-frame holds, and burn the result into video exports.

### 🔴 Live Match Capture & Annotation

- **Local & Network Streams**: Connect directly to capture cards/webcams or network stream URLs (RTSP, HTTP).
- **Live Preview & Recording**: Native FFmpeg backend records directly to `.mp4` while providing an ultra-low latency HLS preview stream for the interface.
- **Real-Time Tagging**: Annotate events live as the match unfolds without waiting for the final video file.

### 📍 Tracking Data Integration (Quantitative)

- **Multi-Format Import**: Rust-native support for processed CSV (Metrica, databallpy), **Opta F24/F7 + 25 Hz TRACAB**, **Opta Match XML + 10/25 Hz TGV**, and **FIFA EFI (50 Hz)**, with bundle preflight and quality validation.
- **2D Pitch Visualization**: Synchronized tactical view with trustworthy jersey numbers displayed inside player markers.
- **Live Tactical Overlays**: Real-time velocity trails, Voronoi space control, convex hulls and team dimensions, team centers, phase-aware formation detection, and a stabilized man/zonal/free marking network; formation and marking overlays fade during dead-ball phases.
- **Automatic Synchronization**: Tools to align video time with tracking data timestamps using visual cues (kickoff, etc.).
- **Physical Metrics**: Rust-based **Velocity**, **Distance Covered**,and **Acceleration**, with sortable player/team columns and a centered, color-coded five-zone speed legend.

### 📊 Advanced Analysis Tools

- **Player Heatmaps**: Generate 2D Gaussian Kernel Density Estimation (KDE) heatmaps to visualize player positioning hotspots.
  - Configurable bandwidth (smoothing) and date/event filtering.
  - High-resolution export (PNG) and clipboard support.
- **Descriptive Statistics**:
  - **Sunburst Chart**: Visualize the hierarchical distribution of match labels (e.g., Category → Subcategory → Label) with interactive tooltips and proportion breakdowns.
  - **Sankey Diagram**: Trace chronological state transitions and event flows throughout the match to identify tactical patterns and sequential dependencies.
  - Interactive nodes and links with high-resolution export (PNG/SVG) capabilities.
- **Event Distribution**: Plot primary events (`pass`, `shot`, `dribble`, `tackle`) on a schematic pitch, colored by type with per-type frequencies. Events are attributed to the correct team via possession (passes/dribbles) or attacking direction (shots), with Team/Category/Subcategory/Label filters and an interactive legend.
- **Reliability Analysis**: **Cohen's κ** for two raters and **Fleiss' κ** for multiple raters, with bootstrap confidence intervals, confusion matrix, observed agreement, PABAK/prevalence/bias diagnostics, and temporal IoU.
- **Data Export**: Export fused datasets (Video Events + Derived annotations + Tracking data) to CSV/JSON for external analysis (Python/R).

## Technology Stack

| Layer               | Technologies                                                                |
| ------------------- | --------------------------------------------------------------------------- |
| **Frontend**        | React 19, TypeScript, **Shadcn UI**, Zustand, TanStack Query                |
| **Backend**         | **Tauri v2 (Rust)**, **DuckDB** (Analytical SQL), SQLite (Project Metadata) |
| **Visualization**   | **Konva.js** (2D Pitch), Recharts                                           |
| **Data Processing** | Rust-native parsers (CSV/JSON), Polars/ndarray (for performance metrics)    |

## Getting Started

### Download the app

Get the installers from [the latest release](https://github.com/ouyang1030/DataballPro/releases/latest).
On Windows, choose **`x64-setup.exe` (recommended)** for the smaller download.
The **MSI** remains available for managed enterprise deployments.
On macOS, choose the ARM64 `.dmg`; on Linux, choose the `.AppImage`.

### Prerequisites

- **Node.js**: 24+ (see `.nvmrc`)
- **Rust**: Latest stable
- **OS**: macOS, Windows, or Linux (AppImage)

### Installation & Run

```bash
# 1. Clone the repository
git clone https://github.com/ouyang1030/databall_pro.git
cd databall_pro

# 2. Install dependencies
npm install

# 3. Run Development Server
npm run tauri:dev

# 4. Build an installer (requires the release models, FFmpeg and its licenses)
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

- **[Help Center](https://ouyang1030.github.io/DataballPro/)**: User-facing guides — Fundamentals, Annotation, Telestration, Tracking Data, Analysis, Sharing — plus a reference section. Source in [`docs-site/`](docs-site/README.md); `docs.yml` builds it here and publishes the HTML to the public repo's Pages branch.
- **[Developer Docs](docs/developer/README.md)**: Architecture overview and pattern guides.

## License

[PolyForm Noncommercial License 1.0.0](LICENSE.md) — free for research, teaching,
and other noncommercial use;
