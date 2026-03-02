Work in progress... 

For videos with people speaking, app expects [https://github.com/m-bain/whisperX](https://github.com/m-bain/whisperX) to be available on port 9000 to get timestamped transcript. 


# Media Editing Agent

An AI-powered media editing agent built on a dual-agent **Planner/Executor** architecture. The system orchestrates complex video projects, reasoning about narrative sequences conceptually before delegating mathematically verified edits to a rendering engine.

## Architecture

The system is split into two primary layers, communicating via an intermediate Edit Decision List (EDL) and a shared SQLite project catalog.

1. **Planner Agent** (`src/planner/`): The creative orchestration layer. It interviews the user, catalogs source footage, runs cross-clip analysis, authors the Edit Decision List (EDL), and delegates rendering. It uses lightweight heuristics (WASM-based scene detection, dual-window audio peak analysis) to preprocess media, saving large VLM context windows for high-level creative reasoning.
2. **Executor Agent** (`src/executor/`): The technical execution layer. It receives discrete work orders from the Planner, renders edits using CLI tools (like `ffmpeg`), and validates the output through deterministic geometric verification (e.g., BlazeFace ONNX for face bounding box math).

For detailed technical specifications, see:
- [ARCHITECTURE.md](./ARCHITECTURE.md) (Executor design and deterministic verification)
- [PLANNER.md](./PLANNER.md) (Planner flow, database schema, and subagent delegation)

## Key Features

- **Heuristic-First, VLM-Second:** Uses fast, local tools like `@doedja/scenecut` (WASM motion estimation) and audio PCM analysis to find key moments before any pixels are sent to the Vision-Language Model.
- **Token-Optimized Context:** Instead of sending hundreds of individual frames, the agent stitches semantically important keyframes into a single low-resolution composite grid image using `sharp`.
- **Deterministic Verification:** Uses local ML models (`onnxruntime-node` + BlazeFace) to verify geometric constraints (e.g., "center the skater"), replacing subjective LLM self-review with mathematical guarantees. 
- **Two-Tier Execution:** 
  - *Tier A*: Standard operations run through a typed JSON timeline translated deterministically into ffmpeg `filter_complex` commands.
  - *Tier B*: Exotic operations drop down to raw CLI commands, protected by a 3-tier escalating retry matrix.
- **Fail Loudly & Keep Originals Immutable:** Original media is never overwritten. All renders are written incrementally to `/tmp/agent_renders/` and subjected to post-execution sanity checks.

## Prerequisites

The agent relies on several system-level binaries which must be installed and accessible on your `$PATH`:

- **ffmpeg** (>= 6.0) - Video rendering, filter graphs, audio extraction
- **ffprobe** - Stream and temporal validation
- **ExifTool** (>= 12.0) - Fast metadata extraction

*(Note: Heavy dependencies like standard `sharp`, `@xenova/transformers`, and `onnxruntime-node` are handled directly via npm).*

## Development Setup

```bash
# 1. Install dependencies
npm install

# 2. Build the TypeScript source
npm run build

# 3. Test compilation
npm test
```

## Usage

The system is designed to be invoked by dropping media files into the `pi` terminal harness. 

You can also run project-specific scripts like the mashup generator directly:
```bash
node dist/run-mashup.js
```
