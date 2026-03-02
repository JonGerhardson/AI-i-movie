# Media-Editing Agent — Executor Specification

> The technical execution layer for media editing operations. Receives work orders from the Planner agent (or direct user commands), renders edits using CLI tools, and validates output through deterministic verification.

**Companion document:** This spec defines the Executor agent. The Planner agent — which handles project management, footage cataloging, and EDL authoring — is defined in `PLANNER.md`. The Executor operates as a subagent invoked by the Planner, or independently for one-off edits.

---

## 1. System Overview

This agent executes discrete media editing operations. In project mode, it receives work orders from the Planner agent containing source file references, trim points, effects, and intent classifications derived from the EDL. In standalone mode, a user drops a single media file into `pi` and issues direct editing commands. The execution pipeline is identical in both modes.

### Core Principles

- **Heuristic-first, VLM-second.** Traditional signal processing handles scene detection and audio analysis. The VLM only sees pre-filtered, semantically meaningful content.
- **Deterministic verification over self-review.** Geometric correctness is validated by dedicated CV models (BlazeFace ONNX via `onnxruntime-node`), not by the same VLM that planned the edit.
- **Fail loudly.** Silent failures (zero exit code, garbage output) are caught by mandatory post-execution sanity checks. All original files are immutable.

### Core Stack

| Component | Role | Version | License |
|---|---|---|---|
| `pi` | Orchestrator / terminal harness | >= 0.20.2 | MIT |
| Qwen2.5-VL | Vision-language model (brain) | 72B (API) or 7B (local) | Apache 2.0 |
| ffmpeg | Video rendering, audio extraction, heuristic analysis | >= 6.0 (tested on nightly N-123094, 2026-03-01) | User's local GPL/LGPL build |
| `structured.ts` | Custom JSON timeline → ffmpeg `filter_complex` translator (Tier A) | — | Project code |
| `sharp` | Grid stitching, frame resizing, SVG text overlays | ^0.34.5 | Apache 2.0 |
| ExifTool | Metadata extraction | >= 12.0 | Perl Artistic License |
| `@doedja/scenecut` | WASM-based scene detection (Xvid motion estimation + SIMD) | latest | GPL-2.0 |
| `onnxruntime-node` | BlazeFace ONNX inference for deterministic geometric verification | ^1.24.2 | MIT |
| `xxhash-wasm` | Fast content hashing for workspace identity | latest | MIT |

**Installation model:** The agent does not bundle system binaries. `ffmpeg` and `ExifTool` must exist on the user's system `$PATH`. This sidesteps GPL/LGPL distribution obligations entirely — compliance responsibility sits with the end-user's local environment. `@doedja/scenecut`, `sharp`, `onnxruntime-node`, and `xxhash-wasm` are installed as npm dependencies. The BlazeFace ONNX model (`models/blazeface.onnx`, 524KB) is bundled in the repository.

**Replaced dependencies:** The original spec referenced `simple-ffmpeg` (declarative JSON→ffmpeg bridge), `magickwand.js` (ImageMagick-7 bindings), and `@mediapipe/tasks-vision` (geometric verification). During implementation: (1) `simple-ffmpeg` turned out to be a thin CLI wrapper, not a declarative bridge — we built our own JSON timeline renderer in `src/executor/execution/structured.ts`; (2) `magickwand.js` requires ImageMagick-7 dev headers which may not be installed — `sharp` handles grid stitching with no system dependencies; (3) `@mediapipe/tasks-vision` requires browser APIs (WebGL, `TexImageSource`) — `onnxruntime-node` with a BlazeFace ONNX model provides server-side face detection.

**API considerations:** If routing VLM inference through OpenRouter or DashScope, the operator's terms of service govern rate limits, acceptable use, and whether automated agent loops are permitted. Verify before deploying.

**Hardware minimums:** The Qwen2.5-VL 72B model requires multiple high-end GPUs or a Mac Studio with 128GB+ unified memory. For consumer hardware (RTX 4090 / 24GB VRAM, or MacBook Pro / 32GB RAM), the 7B parameter variant is the practical ceiling for responsive terminal interaction.

---

## 2. End-to-End Data Flow

This is the consolidated execution loop — the "main function" of the agent.

```
┌─────────────────────────────────────────────────────────────────┐
│  USER DROPS video.mp4 INTO pi                                   │
└──────────────────────────┬──────────────────────────────────────┘
                           │
                           ▼
               ┌───────────────────────┐
               │  1. INGEST & STATE    │
               │     Fast-hash file    │
               │     Check workspace   │
               └───────────┬───────────┘
                           │
              ┌────────────┴────────────┐
              │                         │
     Workspace exists            No workspace
     & manifests fresh
              │                         │
              ▼                         ▼
       Load cached            ┌─────────────────────┐
       JSON manifests         │  2. HEURISTIC PASS   │
              │               │  (parallel on SSD,   │
              │               │   sequential on HDD) │
              │               │                      │
              │               │  ├─ Scene detection   │
              │               │  │  → scenes.json     │
              │               │  │                    │
              │               │  └─ Audio peak detect │
              │               │     → audio_peaks.json│
              │               └──────────┬────────────┘
              │                          │
              └────────────┬─────────────┘
                           │
                           ▼
               ┌───────────────────────┐
               │  3. CONTEXT ASSEMBLY  │
               │  Extract frames at    │
               │  scene midpoints      │
               │  Stitch into grid     │
               │  Inject grid + JSON   │
               │  into VLM context     │
               └───────────┬───────────┘
                           │
                           ▼
               ┌───────────────────────┐
               │  4. VLM PLANNING      │
               │  Outputs:             │
               │  ├─ Intent JSON block │
               │  └─ Edit definition   │
               └───────────┬───────────┘
                           │
              ┌────────────┴────────────┐
              │                         │
     Standard operation          Exotic operation
     (trim, concat, overlay,     (custom filters,
      text, transitions)          geq, xstack, etc.)
              │                         │
              ▼                         ▼
     VLM outputs structured      VLM outputs raw
     JSON timeline               CLI command(s)
              │                         │
              └────────────┬────────────┘
                           │
                           ▼
               ┌───────────────────────┐
               │  5. HUMAN GATE        │
               │  Display plan +       │
               │  timestamps           │
               │  User approves or     │
               │  steers               │
               └───────────┬───────────┘
                           │
              ┌────────────┴────────────┐
              │                         │
     JSON path                   Raw CLI path
              │                         │
              ▼                         ▼
     structured.ts renders       Execution wrapper
     deterministically           runs command
     (no retry needed)                  │
              │                         ▼
              │                  Sanity check ── Fail ──→ RETRY MATRIX
              │                         │                 (3-tier, see §6)
              └────────────┬────────────┘
                           │ Pass
                           ▼
               ┌───────────────────────┐
               │  7. DETERMINISTIC     │
               │     VERIFICATION      │
               │  (if geometric intent)│
               │  BlazeFace ONNX      │──── Fail ──→ Feed delta to VLM
               │  bounding box math    │              for targeted re-render
               └───────────┬───────────┘
                           │ Pass (or N/A)
                           ▼
               ┌───────────────────────┐
               │  8. OUTPUT            │
               │  File in              │
               │  /tmp/agent_renders/  │
               │  User moves to final  │
               │  destination          │
               └───────────────────────┘
```

---

## 3. Heuristic Pre-Processing (Node-Native)

All heuristic analysis runs in-process or through managed subprocesses. No Python dependencies.

### 3.1 Visual Scene Detection (@doedja/scenecut)

Scene detection uses the `@doedja/scenecut` WASM library, which runs the Xvid motion estimation algorithm in-process with SIMD acceleration. This replaces the previous approach of spawning an ffmpeg subprocess and parsing stdout for `pts_time` values.

**Why this is better than ffmpeg's `select` filter:**

- **No subprocess, no stdout parsing.** Scene boundaries are returned as structured data directly in TypeScript.
- **Motion estimation vs. pixel difference.** The Xvid algorithm analyzes inter-frame motion vectors rather than simple frame-to-frame pixel deltas, providing more reliable detection of gradual transitions (dissolves, fades) that ffmpeg's `gt(scene,N)` threshold misses.
- **Deterministic output.** No regex parsing of ffmpeg's verbose log format — the library returns typed results.

**Configuration:**

| Parameter | Default | Notes |
|---|---|---|
| `sensitivity` | `0.4` | Tunable per content type. Lower values catch softer transitions but increase noise. |
| `min_scene_duration` | `2.0s` | Deduplication interval. After a scene trigger, all subsequent triggers within this window are ignored. |

**Known limitation:** While motion estimation handles dissolves better than pixel-difference thresholds, extremely slow fades (>3 seconds) may still be missed. The sensitivity and deduplication interval should be tuned per content type — both are exposed in the extension's configuration.

### 3.2 Audio Peak Detection (PCM Sliding Window)

**Extraction command:**

```bash
ffmpeg -i input.mp4 -vn -ac 1 -ar 8000 -f f32le pipe:1
```

The extension reads the piped float32 buffer directly in TypeScript and runs a dual-window amplitude analysis.

**Dual-window parameters:**

| Window | Size | Threshold | Detects |
|---|---|---|---|
| Sustained energy | 4000 samples (500ms) | 0.15 amplitude (normalized 0.0–1.0) | Crowd reactions, sustained engine noise, music swells |
| Transient peak | 400 samples (50ms) | 0.40 amplitude | Sharp impacts (skateboard snaps, claps, clapboards) |

**Deduplication:** Any timestamp where either window exceeds its threshold is recorded. Peaks within a 1-second interval are collapsed to a single entry.

**Output:** `audio_peaks.json` written to the workspace directory.

### 3.3 I/O Note

Scene detection runs in-process via WASM and does not contend for disk I/O. Audio analysis requires an ffmpeg subprocess for PCM extraction. On spinning disks or network-mounted filesystems, avoid running other heavy I/O operations concurrently with the audio extraction pass. The extension should expose a `parallel_heuristics` config flag for environments where this matters.

---

## 4. Context Assembly

### 4.1 Semantic Frame Extraction

Linear frame extraction (e.g., 1 frame per N seconds) is replaced by scene-driven extraction.

**Logic:**

1. For every detected scene boundary, extract the frame at the mathematical midpoint of the scene.
2. If a scene exceeds 10 seconds (e.g., a static vlog shot), fall back to extracting one frame every 5 seconds within that segment.
3. **Hard cap:** 60 frames total, regardless of video length, to prevent VRAM exhaustion and context window degradation.

### 4.2 Grid Stitching (Token Optimization)

Instead of passing individual frames into the VLM, the extension uses `sharp` to stitch extracted frames into a single low-resolution composite grid (e.g., 5×12, 6×10, etc., depending on frame count). Timestamps are burned into each frame via SVG text overlays composited onto each cell.

Using `sharp` keeps the grid stitching logic entirely in TypeScript with no system dependencies (unlike `magickwand.js` which requires ImageMagick-7 dev headers). Each cell is resized to 320×180, with a maximum of 12 columns.

Qwen2.5-VL reads the single grid image, drastically reducing token overhead while maintaining spatial and temporal awareness.

### 4.3 Timeline Manifest

The grid image is accompanied by a structured JSON manifest injected into the system prompt:

```json
{
  "media": "skate_raw.mp4",
  "resolution": "1920x1080",
  "duration": "00:05:32",
  "codec": "h264",
  "fps": 29.97,
  "scenes": [
    {"index": 0, "start": "00:00:00", "end": "00:00:08", "midframe_grid_pos": 0},
    {"index": 1, "start": "00:00:08", "end": "00:00:14", "midframe_grid_pos": 1}
  ],
  "audio_peaks": [
    {"timestamp": "00:00:12", "type": "transient", "amplitude": 0.62},
    {"timestamp": "00:01:22", "type": "sustained", "amplitude": 0.21}
  ],
  "frames_provided": [
    {"grid_position": 0, "timestamp": "00:00:04"},
    {"grid_position": 1, "timestamp": "00:00:11"}
  ]
}
```

---

## 5. VLM Planning & the Intent Contract

### 5.1 System Prompt

The `SYSTEM.md` replaces `pi`'s default coding persona:

> You are an expert video editor and colorist. You manipulate media using two methods:
>
> **For standard operations** (trimming, concatenation, transitions, text overlays, audio mixing, platform presets): Output a structured JSON timeline definition following the `StructuredTimeline` schema. The executor's `structured.ts` handles all filtergraph wiring and stream mapping deterministically.
>
> **For exotic operations** (custom filter expressions, per-pixel math via `geq`, complex `xstack` layouts, experimental filters): Output precise raw CLI commands for ffmpeg or ImageMagick.
>
> Always prefer the JSON path when possible. You never overwrite source files. All outputs go to `/tmp/agent_renders/`.

### 5.2 Structured Intent Output

Before generating any CLI command, Qwen-VL must output a JSON control block declaring its interpretation of the edit:

```json
{
  "intent_class": "INTENT_CENTER",
  "rationale": "The user requested the skater to be the focal point of a 9:16 vertical crop."
}
```

**Intent classes:**

| Class | Geometric Constraint | Verification Method |
|---|---|---|
| `INTENT_CENTER` | Face centroid within 45–55% of X and Y axes | BlazeFace ONNX |
| `INTENT_THIRDS` | Face centroid within 28–38% or 62–72% of X/Y | BlazeFace ONNX |
| `INTENT_HEADROOM` | Face centroid Y-axis below 20%; X-axis unconstrained | BlazeFace ONNX |
| `INTENT_STYLISTIC` | No geometric constraint | VLM subjective evaluation |

### 5.3 Intent Validation

The extension performs a keyword heuristic cross-check on the user's original prompt before trusting the VLM's classification. VLM-declared confidence scores are not used — LLMs are poorly calibrated at producing numeric confidence values (scores tend to cluster at 0.85–0.99, rendering any threshold meaningless). The keyword heuristic is the sole automated safety check.

**Contradiction rules:**

- If the prompt contains "center" / "centered" / "middle" but the VLM outputs `INTENT_THIRDS` or `INTENT_STYLISTIC` → **flag contradiction**, trigger human gate.
- If the prompt contains "rule of thirds" but the VLM outputs `INTENT_CENTER` → **flag contradiction**, trigger human gate.
- If the prompt contains clear geometric language ("crop", "frame", "fit") but the VLM outputs `INTENT_STYLISTIC` → **flag contradiction**, trigger human gate.
- If no geometric keywords are detected and the VLM outputs a geometric intent → **flag for confirmation** (the VLM may be inferring correctly, but the user should verify).

### 5.4 Two-Tier Execution Model

The VLM's edit output takes one of two forms, depending on operation complexity:

**Tier A — Structured JSON (Standard Operations):**

For common editing operations — trimming, concatenation, transitions (xfade), text overlays, audio mixing, and platform-specific presets — the VLM outputs a strictly typed JSON timeline definition conforming to the `StructuredTimeline` schema:

```json
{
  "execution_tier": "structured",
  "timeline": [
    {
      "file": "/mnt/media/skate_raw.mp4",
      "start": "00:00:12",
      "end": "00:00:15",
      "transition": {"type": "xfade", "duration": 0.5}
    },
    {
      "file": "/mnt/media/skate_raw.mp4",
      "start": "00:01:22",
      "end": "00:01:28"
    }
  ],
  "filters": {"vignette": true},
  "output_preset": "h264_high"
}
```

The executor's `structured.ts` ingests this JSON and deterministically builds the ffmpeg `filter_complex`, stream mapping, and encoding configuration. **The Escalating Retry Matrix does not apply to this path** — if the JSON is schema-valid, the rendering is deterministic. Schema validation failures are caught before execution and returned to the VLM as a single correction prompt.

**Tier B — Raw CLI (Exotic Operations):**

For operations that exceed the structured renderer's capabilities — custom `geq` expressions, complex `xstack` layouts, unusual filter chains, per-pixel math, or any filter not covered by the `StructuredTimeline` schema — the VLM outputs raw CLI commands:

```json
{
  "execution_tier": "raw_cli",
  "commands": [
    "ffmpeg -i input.mp4 -vf \"geq=r='clip(r(X,Y)*1.2,0,255)':g='g(X,Y)':b='b(X,Y)'\" -y /tmp/agent_renders/output.mp4"
  ]
}
```

**The Escalating Retry Matrix applies exclusively to this path.** Raw CLI commands are inherently fragile and require the full three-tier error recovery system.

**Routing logic:** The extension inspects the `execution_tier` field. If the VLM outputs `raw_cli` for an operation that `structured.ts` could handle (detected by checking if the command uses only standard filters and codecs), the extension logs a warning but does not block execution — the VLM may have a valid reason for the raw path.

### 5.5 The Human Gate

All destructive or subjective edits require explicit user approval before rendering.

**Display format:**

```
─── EDIT PLAN ───────────────────────────────
Intent:    INTENT_CENTER
Rationale: Center subject's face in 9:16 crop
Proposed:  magick portrait.jpg -crop 1080x1920+420+0 output.jpg
Output:    /tmp/agent_renders/portrait_crop.jpg
─────────────────────────────────────────────
Proceed? [Enter] to approve / type correction:
```

The user can approve, reject, or type a steering correction that is fed back into the VLM context.

---

## 6. Execution Wrapper & Sanity Checks

### 6.1 Execution Paths

The wrapper handles two distinct execution paths (see §5.4):

**Structured JSON path (Tier A):** The wrapper validates the VLM's JSON against the `StructuredTimeline` schema. If valid, `structured.ts` builds and executes the ffmpeg command deterministically. If the schema validation fails, the exact validation error is returned to the VLM in a single correction prompt (not the full retry matrix). Post-execution sanity checks (§6.3) still apply to the rendered output.

**Raw CLI path (Tier B):** The wrapper executes the command string directly. Both post-execution sanity checks (§6.3) and the Escalating Retry Matrix (§6.4) apply.

### 6.2 Immutability Rule

All CLI commands are executed within a sandboxed environment:

- **Source files are read-only.** The extension mounts originals with read-only access during execution.
- **All outputs write to `/tmp/agent_renders/`.** The user must manually move approved files to their working directory.
- **The `-y` flag is never passed** unless explicitly targeting a file within the staging directory.

### 6.3 Post-Execution Sanity Checks

After every command that exits with code 0 (both Tier A and Tier B), the wrapper runs mandatory validation before returning control to the VLM:

| Check | Method | Failure Condition |
|---|---|---|
| File existence & size | `fs.statSync()` | File missing or < 1KB |
| Stream validation | `ffprobe -v error -show_entries stream=codec_type -of json` | No video stream present |
| Duration check | `ffprobe` duration vs. expected duration | Deviation > 20% from expected (operation-dependent) |
| Black frame detection | `ffmpeg -vf blackdetect=d=2:pix_th=0.1 -f null -` | > 50% of output is black frames |

**Black frame detection is conditional:** It runs only when the operation involved a complex filter graph (concatenation, timeline manipulation, overlay). Simple operations (crop, resize, single trim) skip this check for performance.

**On failure:** The wrapper overrides the success state, treats the result as a non-zero exit, and routes it into the Escalating Retry Matrix with a descriptive message (e.g., "Command succeeded but produced a 0-byte file. The filtergraph likely dropped all frames.").

### 6.4 The Escalating Retry Matrix (Raw CLI Path Only)

When a **Tier B (raw CLI)** command fails (either via non-zero exit or failed sanity check), the wrapper executes a stateful three-tier escalation. **This matrix does not apply to Tier A (structured JSON) operations** — those use schema validation with a single correction prompt instead.

**Tier 1 — Quick Fix:**

Feed the exact `stderr` (or sanity check failure description) to Qwen-VL.

> Prompt: "Command failed: `[stderr]`. Output the corrected command. No explanations."

**Tier 2 — Re-Grounding:**

If Tier 1 fails, the model has lost track of syntax rules. The extension retrieves the relevant tool definition from `SKILL.md` and injects it alongside the new error.

> Prompt: "Command failed again: `[stderr]`. Review these strict syntax rules: `[SKILL.md excerpt]`. Output the corrected command."

**Tier 3 — Decomposition:**

If Tier 2 fails, the operation is too complex for a single command.

> Prompt: "Command failed a third time. Stop attempting a single command. Break this operation down into sequential steps using temporary files in `/tmp/agent_renders/`. Output the full bash script."

**Hard stop:** If Tier 3 fails, the agent halts entirely and surfaces the full error chain to the user. No further retries. This prevents infinite loops and unbounded token drain.

---

## 7. Deterministic Verification (BlazeFace ONNX)

### 7.1 When It Runs

Deterministic verification runs only for geometric intent classes (`INTENT_CENTER`, `INTENT_THIRDS`, `INTENT_HEADROOM`). For `INTENT_STYLISTIC`, the system falls back to VLM subjective evaluation.

### 7.2 The Verification Loop

1. The extension extracts a sample frame from the rendered output.
2. BlazeFace ONNX model runs via `onnxruntime-node` for face detection (128×128 input, returns bounding boxes + landmarks).
3. The extension calculates the face bounding box centroid and checks it against the geometric constraints defined by the intent class.

### 7.3 Constraint Definitions

| Intent | X-axis Constraint | Y-axis Constraint |
|---|---|---|
| `INTENT_CENTER` | Centroid within 45–55% | Centroid within 45–55% |
| `INTENT_THIRDS` | Centroid within 28–38% OR 62–72% | Centroid within 28–38% OR 62–72% |
| `INTENT_HEADROOM` | Unconstrained | Centroid below 20% of frame |

### 7.4 On Failure

If the geometric check fails, the extension calculates the exact pixel delta and feeds it back to Qwen-VL as a targeted correction:

> "The face centroid is currently at X=38%, Y=52%. Target for INTENT_CENTER is 45–55% on both axes. The face is 76px too far left. Adjust the crop offset and output the corrected command."

This replaces vague "try again" prompts with mathematically precise correction data.

---

## 8. State Persistence & Session Recovery

### 8.1 The Workspace Directory

**Standalone mode:** When media is dropped directly into `pi` for a one-off edit, the extension creates a per-file workspace:

```
.pi-workspace/media_<hash>/
├── scenes.json
├── audio_peaks.json
├── timeline_map.json
├── grid.jpg
└── meta.json
```

**Project mode:** When operating as a subagent of the Planner, the Executor reads from per-source workspaces nested within the project directory structure. See `PLANNER.md` §3.1 for the project workspace layout. The Executor does not create or modify the project-level workspace — it only reads source workspaces and writes rendered output to the staging directory.

### 8.2 Fast Hashing

Hashing a multi-gigabyte video file with SHA-256 is prohibitively slow. The extension uses a composite key via `xxhash-wasm` (WASM-compiled xxHash for near-native performance in Node.js):

```
hash = xxhash64(file_size + first_1MB + last_1MB)
```

This runs in milliseconds and is virtually collision-proof for media files. The hash is a **content hash**, not a filename hash — re-encoded files with the same name produce different workspace directories.

### 8.3 Staleness Policy

`meta.json` records:

```json
{
  "created_at": "2026-02-28T14:30:00Z",
  "source_hash": "a1b2c3d4",
  "source_filename": "skate_raw.mp4",
  "pi_extension_version": "1.0.0"
}
```

**Recovery logic:**

1. User drops a file into `pi`.
2. Extension computes the fast hash.
3. If `.pi-workspace/media_<hash>/` exists:
   - If `created_at` is within 7 days → load cached manifests, skip heuristic pass.
   - If `created_at` is older than 7 days → warn: `"Loaded cached scene data from 8 days ago. Reprocess media? (y/N)"`.
4. If no workspace exists → run full heuristic pass.

---

## 9. SKILL.md Definitions

The `SKILL.md` files provide Qwen-VL with strict references for generating valid edit definitions. These are injected into context on demand (progressive disclosure) to avoid overwhelming the prompt cache.

### Required Skills

| Skill | Scope | Execution Tier |
|---|---|---|
| `structured-timeline-skill` | `StructuredTimeline` JSON schema, supported transitions, filter syntax, preset definitions, platform targets | Tier A (structured) |
| `ffmpeg-raw-skill` | Raw filter graph syntax, codec flags, stream mapping, complex filter chains | Tier B (raw CLI) |
| `imagemagick-skill` | Resize, smart crop, color balance, LUT application (via raw `magick` CLI) | Tier B (raw CLI) |
| `ffprobe-skill` | Resolution, framerate, codec, duration, stream queries | Analysis |

The `structured-timeline-skill` is the **default reference** injected when the VLM begins planning. The `ffmpeg-raw-skill` is injected only when the VLM declares `"execution_tier": "raw_cli"` or during Tier 2 (Re-Grounding) of the retry matrix.

Each skill file must include explicit syntax rules, common pitfalls (e.g., `trim` filter requires seconds not HH:MM:SS, `concat` requires interleaved `[v0][a0][v1][a1]` ordering, `-map` flags must be separate CLI args not embedded in filter_complex), and examples of valid output. The `ffmpeg-raw-skill` in particular is the reference material injected during Tier 2 of the retry matrix.

---

## 10. Example Workflows

### Workflow A: Smart Crop (Photography)

1. User drags `portrait.jpg` into `pi` and types: *"Crop this for an Instagram story, but keep the subject's face centered."*
2. Extension runs BlazeFace ONNX face detection on the input image to get baseline coordinates.
3. VLM outputs `{"intent_class": "INTENT_CENTER", ...}` and a `magick` crop command calculated for 9:16 aspect ratio. (Image operations use raw CLI since the structured timeline covers video only.)
4. Human gate displays the plan. User approves.
5. Execution wrapper runs the command (Tier B — raw CLI). Sanity check confirms the output file is valid.
6. BlazeFace ONNX verification confirms the face centroid is within 45–55% of both axes.
7. Output is placed in `/tmp/agent_renders/portrait_story.jpg`.

### Workflow B: Highlight Reel (Video)

1. User drops `skateboarding_raw.mp4` into `pi`. Extension computes the fast hash (via `xxhash-wasm`), finds no cached workspace.
2. Heuristic pass runs: `@doedja/scenecut` produces `scenes.json` (14 scenes) in-process via WASM, audio peak detection produces `audio_peaks.json` (8 transient peaks, 3 sustained peaks).
3. Extension extracts mid-scene frames, stitches a 4×4 grid with timestamp overlays (via `sharp`), and injects the grid image + manifests into Qwen-VL context.
4. User types: *"Cut out all the failed attempts. Make a 15-second highlight reel of the landed tricks, and add a subtle vignette."*
5. VLM analyzes the grid and audio peaks. For each heuristic-flagged segment (the 3 seconds around each transient audio peak), the extension passes individual frame sequences to the VLM with the prompt: *"Does the skater land the trick in this sequence, or fall? Reply only with LANDED or FAILED."*
6. VLM classifies segments. Agent outputs `{"intent_class": "INTENT_STYLISTIC", ...}` and a structured JSON timeline (Tier A) with trim points, concatenation, and vignette filter — since trimming + concatenation + vignette are all standard operations covered by the `StructuredTimeline` schema.
7. Human gate displays: `Proposed cuts: [00:12-00:15, 01:22-01:28, 02:45-02:49, 03:33-03:38]. Total: 14.8s. Execution: structured JSON (deterministic). Proceed?`
8. User approves. `structured.ts` renders the timeline deterministically. No retry matrix needed.
9. Sanity checks: file exists, > 1KB, has video stream, duration ~15s, black frame detection runs (complex filter graph). All pass.
10. No geometric verification (stylistic intent). Output placed in `/tmp/agent_renders/highlights.mp4`.

---

## Appendix: Known Limitations & Future Work

- **VLM temporal reasoning is imperfect.** Classifying "landed vs. failed trick" from sparse keyframes will have errors. The human gate is the final safety net. Future iterations should incorporate WASM-based optical flow analysis (e.g., the `oflow` library) combined with MediaPipe pose estimation for deterministic action classification — for example, tracking whether the skater's center of mass remains above a height threshold for N frames after an audio transient.
- **Scene detection tuning.** While `@doedja/scenecut`'s motion estimation handles gradual transitions better than pixel-difference thresholds, extremely slow fades may still be missed. A future "auto-tune" pass could sample a short segment and calibrate the sensitivity parameter.
- **Structured timeline schema coverage.** The two-tier model defaults to structured JSON, but the boundary between "standard" and "exotic" operations depends on what `structured.ts` supports. Currently: trim, concat, xfade transitions, acrossfade, basic video filters, and encoding presets (h264_high, h264_fast, h265_high, prores, copy). Operations like text overlays, complex xstack layouts, or per-pixel math require Tier B.
- **Single-model dependency.** The architecture is designed around Qwen2.5-VL but is not hard-coupled to it. Any VLM that accepts image input and can produce structured JSON output can be substituted by updating `models.json` and the system prompt.
- **No real-time preview.** The current architecture is batch-oriented. A future extension could pipe ffmpeg's preview output to a terminal-based video viewer for real-time feedback on filter adjustments.
