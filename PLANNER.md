# Planner Agent — Architecture Specification

> The creative orchestration layer for multi-file video projects. Interviews the user, catalogs source footage, reasons about narrative structure, authors the Edit Decision List, and delegates rendering to the Executor subagent.

**Companion document:** This spec defines the Planner agent. The Executor agent is defined in `ARCHITECTURE.md`. The two agents communicate through the EDL and the shared project workspace.

---

## 1. System Overview

The Planner is the primary user-facing agent. It handles everything *before* a clip is rendered: understanding what the user has, what they want, and how to get there. The Executor (defined in `ARCHITECTURE.md`) handles the *how* — the actual media manipulation.

### Role Division

| Concern | Planner | Executor |
|---|---|---|
| User conversation | Primary interface | Direct access available for one-off edits |
| Source understanding | Catalogs and classifies all footage | Sees only the single clip it's rendering |
| Creative decisions | Proposes structure, sequence, pacing | Follows instructions from EDL segments |
| Taxonomy & tagging | Defines and applies classification schema | N/A |
| Cross-clip reasoning | Overview grid + CLIP embeddings | N/A |
| EDL authoring | Creates and revises the sequence | Consumes EDL segments as work orders |
| Rendering | Never touches ffmpeg | Sole responsibility |
| Verification | Reviews rendered output for narrative fit | MediaPipe / sanity checks for technical correctness |

### Core Principles

- **Comprehension before execution.** No editing happens until the footage is understood and cataloged. The Planner never rushes to the timeline.
- **User-defined taxonomy.** The system is domain-agnostic. The user defines what matters (trick types, speaker names, locations, emotions) and the Planner classifies against that schema.
- **Persistent project state.** The project survives across sessions. The catalog, EDL, and brief are the source of truth — not conversation history.
- **Cheap parallelism for classification.** Per-clip analysis is delegated to subagents running smaller/cheaper models. The Planner's context window is reserved for project-level reasoning.

### Additional Dependencies (Beyond Executor Stack)

| Component | Role | Version | License |
|---|---|---|---|
| `better-sqlite3` | Project catalog and metadata storage | latest | MIT |
| `@xenova/transformers` | CLIP embeddings for visual similarity detection | latest | Apache 2.0 |
| whisperx-asr (external) | Synchronous speech transcription with word-level timestamps | User-hosted | User's deployment |
| Speakr (external, optional) | Diarized, sentence-level speech transcription with speaker identification | User-hosted | User's deployment |

**Note on `@xenova/transformers`:** First run downloads CLIP model weights (~350MB for `Xenova/clip-vit-base-patch32`). These are cached locally in `~/.cache/`. Embedding generation runs via ONNX Runtime / WASM in Node.js — no Python, no GPU required (though GPU accelerates it).

**Note on transcription backends:** Two backends are supported via the `TranscribeAdapter` interface:

1. **whisperx-asr** (preferred) — Synchronous HTTP endpoint (`POST /asr?word_timestamps=true&output=json`). No auth required. Field name is `audio_file`. Returns segments with optional word-level timestamps from WhisperX alignment. Faster (~3s) since there's no upload/poll cycle. Configure via `speakr_endpoint` pointing to the whisperx-asr host (e.g., `http://localhost:9000`).

2. **Speakr** — Async upload/poll/fetch pipeline (`POST /api/v1/recordings/upload` → `GET .../status` → `GET .../transcript?format=json`). Auth via `X-API-Token` header. Returns diarized, sentence-level segments with speaker names (e.g., `"SPEAKER_01"`). Slower (~6s) due to poll cycle. Speakr may return `FAILED` status when post-transcription steps (summary generation) fail, but the transcript is still available and retrieved. Configure via `speakr_endpoint` + `speakr_token`.

Both backends receive 16kHz mono WAV extracted from the source video via ffmpeg. The adapter normalizes the response into the shared `Transcript` type. If neither is available, `StubAdapter` returns an empty transcript and ingestion proceeds without speech data.

---

## 2. End-to-End Project Flow

```
┌─────────────────────────────────────────────────────────────────┐
│  USER STARTS NEW PROJECT                                        │
│  Drops source files + describes their vision                    │
└──────────────────────────┬──────────────────────────────────────┘
                           │
                           ▼
               ┌───────────────────────┐
               │  1. PROJECT INIT      │
               │  Create workspace     │
               │  Interview user       │
               │  Define taxonomy      │
               │  User approves schema │
               └───────────┬───────────┘
                           │
                           ▼
               ┌───────────────────────┐
               │  2. INGEST            │
               │  Per-file:            │
               │  ├─ Fast hash         │
               │  ├─ Scene detection   │
               │  ├─ Audio peaks       │
               │  ├─ Speakr transcript │
               │  └─ CLIP embeddings   │
               │                       │
               │  Writes to per-source │
               │  workspace dirs       │
               └───────────┬───────────┘
                           │
                           ▼
               ┌───────────────────────┐
               │  3. CATALOG           │
               │  Dispatch subagents   │
               │  per clip:            │
               │  ├─ Classify scenes   │
               │  │   against taxonomy │
               │  ├─ Generate tags     │
               │  └─ Return entries    │
               │                       │
               │  Planner writes to    │
               │  catalog.db           │
               └───────────┬───────────┘
                           │
                           ▼
               ┌───────────────────────┐
               │  4. CROSS-CLIP        │
               │     ANALYSIS          │
               │  ├─ Embedding cluster │
               │  │   (similarity)     │
               │  ├─ Overview grid     │
               │  │   (VLM reasoning)  │
               │  └─ Populate          │
               │     relationships     │
               └───────────┬───────────┘
                           │
                           ▼
               ┌───────────────────────┐
               │  5. USER REVIEW       │
               │  Present catalog      │
               │  User corrects tags   │
               │  Corrections stored   │
               │  as few-shot examples │
               └───────────┬───────────┘
                           │
                           ▼
               ┌───────────────────────┐
               │  6. ASSEMBLY          │
               │  Planner proposes EDL │
               │  based on brief +     │
               │  catalog              │
               │  User reviews and     │
               │  steers sequence      │
               └───────────┬───────────┘
                           │
                           ▼
               ┌───────────────────────┐
               │  7. EXECUTION         │
               │  Planner dispatches   │
               │  EDL segments to      │
               │  Executor subagent    │
               │  ├─ Per-cut rendering │
               │  ├─ Sanity checks     │
               │  └─ Verification      │
               └───────────┬───────────┘
                           │
                           ▼
               ┌───────────────────────┐
               │  8. FINAL ASSEMBLY    │
               │  Concatenate all      │
               │  rendered cuts        │
               │  Apply global effects │
               │  (color grade, audio  │
               │   normalization,      │
               │   captions)           │
               │  User reviews final   │
               │  output               │
               └───────────────────────┘
```

**Non-linear access:** These phases are not strictly sequential. The user can return to any earlier phase at any time — re-catalog new footage, revise the taxonomy, restructure the EDL, or drop down to the Executor directly for a quick one-off edit outside the project context.

---

## 3. Project Initialization

### 3.1 Workspace Structure

When the user starts a new project, the Planner creates the project workspace:

```
.pi-workspace/project_<id>/
├── catalog.db                ← SQLite: scenes, tags, relationships, corrections, embeddings
├── edl.json                  ← Current sequence (human-readable, Executor-consumable)
├── project_brief.json        ← User's vision + taxonomy definition
├── overview_grid.jpg         ← Composite frame grid across all sources
├── sources/
│   ├── media_<hash_a>/       ← Per-file workspace
│   │   ├── scenes.json
│   │   ├── audio_peaks.json
│   │   ├── transcript.json
│   │   ├── grid.jpg
│   │   └── meta.json
│   ├── media_<hash_b>/
│   └── ...
└── meta.json
```

The `project_<id>` uses a user-provided name slugified, or a timestamp-based ID if unnamed. Each source file gets its own sub-workspace using the same fast-hashing scheme defined in the Executor spec (`xxhash-wasm` over file_size + first_1MB + last_1MB).

### 3.2 The Interview

When the user drops source files and provides an initial description, the Planner conducts a structured interview to define the project. This is conversational, not a form — the Planner adapts its questions based on what the user has already communicated.

**Information the Planner needs:**

| Field | Example | Required |
|---|---|---|
| Project type | Skate video, wedding recap, product launch, vlog | Yes |
| Target duration | "About 3 minutes" | Yes (can be approximate) |
| Output platform | YouTube, Instagram Reels, TikTok, broadcast | Yes (determines aspect ratio, encoding) |
| Creative brief | "Energetic, build from simple tricks to the hardest line" | Yes (can be loose) |
| Taxonomy fields | Trick type, obstacle, outcome, location | Yes (Planner proposes, user approves) |
| Taxonomy values | kickflip/heelflip/ollie/..., stairs/rail/ramp/flat/... | Yes per field (extensible during cataloging) |
| Audio direction | Background music, dialogue-driven, natural sound | Recommended |
| Caption requirements | None, subtitles, lower-third captions | Recommended |
| Must-include moments | "Definitely use the kickflip over the 10-stair" | Optional |
| Must-exclude content | "Skip anything with the red-shirt guy" | Optional |

### 3.3 Taxonomy Definition

The Planner proposes a taxonomy schema based on the interview, presented to the user for approval:

```json
{
  "project_type": "skate_video",
  "taxonomy": {
    "fields": [
      {
        "name": "trick_type",
        "type": "enum",
        "values": ["kickflip", "heelflip", "ollie", "tre_flip", "hardflip", "50-50", "boardslide", "other"],
        "extensible": true,
        "required": true
      },
      {
        "name": "obstacle",
        "type": "enum",
        "values": ["stairs", "rail", "ledge", "ramp", "flat", "gap", "manual_pad", "other"],
        "extensible": true,
        "required": true
      },
      {
        "name": "outcome",
        "type": "enum",
        "values": ["clean", "sketchy", "bail"],
        "extensible": false,
        "required": true
      },
      {
        "name": "skater",
        "type": "free_text",
        "required": false
      },
      {
        "name": "spot_name",
        "type": "free_text",
        "required": false
      }
    ]
  }
}
```

Fields marked `extensible: true` allow the VLM to propose new values during cataloging (e.g., discovering a "noseslide" not in the original list). New values are flagged for user approval before being added to the schema.

---

## 4. Ingestion Pipeline

When source files are added to the project, the Planner orchestrates a multi-stage ingestion process. Per-file heuristic analysis reuses the same tools defined in the Executor spec.

### 4.1 Per-File Heuristic Pass

For each source file, the Planner runs (or loads from cache):

| Pass | Tool | Output | Notes |
|---|---|---|---|
| Scene detection | `@doedja/scenecut` | `scenes.json` | In-process WASM, same config as Executor spec §3.1 |
| Audio peaks | ffmpeg PCM + sliding window | `audio_peaks.json` | Same dual-window parameters as Executor spec §3.2 |
| Transcription | whisperx-asr or Speakr | `transcript.json` | Sentence-level (Speakr) or word-level (WhisperX) timestamps |
| Frame extraction | ffmpeg | Per-scene midpoint frames | Same logic as Executor spec §4.1 |
| Grid stitching | `sharp` | `grid.jpg` | Per-file grid for subagent analysis (SVG text overlays for timestamps) |
| CLIP embeddings | `@xenova/transformers` | Stored in `catalog.db` | One 512-dim embedding per representative frame per scene |

### 4.2 Transcription Integration

The Planner extracts audio and sends it to a transcription backend via the `TranscribeAdapter` interface. Audio is pre-processed to 16kHz mono WAV:

```bash
ffmpeg -i input.mp4 -vn -acodec pcm_s16le -ar 16000 -ac 1 output.wav
```

**WhisperX ASR** (preferred, synchronous):

```
POST http://localhost:9000/asr?word_timestamps=true&output=json&language=en
Form field: audio_file=@output.wav
```

Response:
```json
{
  "segments": [
    {"text": " Housing is a human right!", "start": 2.225, "end": 9.785, "speaker": "SPEAKER_00"}
  ],
  "word_segments": [
    {"word": "Housing", "start": 2.225, "end": 2.8, "score": 0.95},
    {"word": "is", "start": 2.8, "end": 3.0, "score": 0.90}
  ],
  "language": "en"
}
```

**Speakr** (async upload/poll/fetch, better speaker diarization):

```
POST /api/v1/recordings/upload  (file + language=en, X-API-Token header)  → { id }
GET  /api/v1/recordings/{id}/status  → { status: "COMPLETED"|"FAILED"|... }
GET  /api/v1/recordings/{id}/transcript?format=json  → { segments }
```

Speakr response (sentence-level, no word timestamps):
```json
{
  "segments": [
    {"speaker": "SPEAKER_01", "sentence": "Housing is a human right!", "start_time": 2.225, "end_time": 9.785}
  ]
}
```

Both are normalized into the shared `Transcript` type:

```json
{
  "source_id": "src_01",
  "language": "en",
  "speech_detected": true,
  "segments": [
    {
      "speaker": "SPEAKER_01",
      "start": "00:00:02.225",
      "end": "00:00:09.785",
      "text": "Housing is a human right!",
      "words": []
    }
  ]
}
```

The `words` array is populated when WhisperX returns word-level alignments; it remains empty for Speakr's sentence-level output.

**Failure handling:** If the transcription backend is unavailable or the audio contains no speech, `transcript.json` is written with an empty `segments` array and `"speech_detected": false`. The Planner proceeds without transcript data — it's enriching, not blocking.

### 4.3 CLIP Embedding Generation

For each scene detected by `@doedja/scenecut`, the extension extracts one representative frame (the scene midpoint) and generates a CLIP embedding:

```typescript
// Lazy-loaded singleton in src/planner/ingest/clip-embed.ts
const { pipeline } = await import('@xenova/transformers');
const extractor = await pipeline('image-feature-extraction', 'Xenova/clip-vit-base-patch32');
const result = await extractor(framePath);
const embedding = new Float32Array(result.data); // 512 dimensions, stored as BLOB in catalog.db
```

**Performance:** Embedding generation for a single frame takes ~50-100ms on CPU. For a project with 500 scenes, the total embedding pass takes roughly 25-50 seconds — acceptable as a one-time ingestion cost.

**Storage:** Embeddings are stored as BLOBs in the `scene_embeddings` table in `catalog.db`. At 512 × 4 bytes = 2KB per embedding, 500 scenes total ~1MB. Negligible.

### 4.4 Ingestion Orchestration

The Planner processes source files with the following parallelism strategy:

- **Scene detection** runs first (in-process WASM, fast) — its output drives frame extraction.
- **Audio peaks**, **Speakr transcription**, and **frame extraction** run in parallel after scene detection completes.
- **Grid stitching** and **CLIP embedding generation** run after frame extraction completes.
- Multiple source files can be ingested concurrently, limited by available CPU cores and memory. The Planner processes up to 4 files simultaneously by default (configurable via `max_parallel_ingest`).

---

## 5. Cataloging

### 5.1 The Catalog Database Schema

```sql
-- Source files
CREATE TABLE sources (
    source_id TEXT PRIMARY KEY,          -- e.g., "src_01"
    filename TEXT NOT NULL,
    file_hash TEXT NOT NULL,             -- xxhash composite key
    duration TEXT,                        -- HH:MM:SS.mmm
    resolution TEXT,                      -- e.g., "1920x1080"
    codec TEXT,
    fps REAL,
    has_speech INTEGER DEFAULT 0,
    ingested_at TEXT NOT NULL             -- ISO 8601
);

-- Detected scenes within source files
CREATE TABLE scenes (
    scene_id TEXT PRIMARY KEY,           -- e.g., "src_01_scene_03"
    source_id TEXT NOT NULL REFERENCES sources(source_id),
    scene_index INTEGER NOT NULL,
    start_time TEXT NOT NULL,            -- HH:MM:SS.mmm
    end_time TEXT NOT NULL,
    duration_seconds REAL NOT NULL,
    midframe_timestamp TEXT,
    grid_position INTEGER,               -- Position in per-file grid
    vlm_description TEXT,                -- Free-text VLM description
    cataloged INTEGER DEFAULT 0,         -- Whether taxonomy tags have been applied
    UNIQUE(source_id, scene_index)
);

-- Taxonomy tags (user-defined schema, VLM-populated)
CREATE TABLE scene_tags (
    scene_id TEXT NOT NULL REFERENCES scenes(scene_id),
    field_name TEXT NOT NULL,             -- e.g., "trick_type"
    field_value TEXT NOT NULL,            -- e.g., "kickflip"
    source TEXT DEFAULT 'vlm',           -- 'vlm' or 'user_correction'
    PRIMARY KEY (scene_id, field_name)
);

-- Auto-generated tags (VLM observations not in taxonomy)
CREATE TABLE scene_auto_tags (
    scene_id TEXT NOT NULL REFERENCES scenes(scene_id),
    tag TEXT NOT NULL,                    -- e.g., "outdoor", "wide_angle", "golden_hour"
    PRIMARY KEY (scene_id, tag)
);

-- Cross-clip relationships
CREATE TABLE scene_relationships (
    scene_id_a TEXT NOT NULL REFERENCES scenes(scene_id),
    scene_id_b TEXT NOT NULL REFERENCES scenes(scene_id),
    relationship TEXT NOT NULL,           -- e.g., "same_spot", "same_trick_different_spot", "sequential_attempt"
    similarity_score REAL,               -- Cosine similarity from CLIP embeddings
    source TEXT DEFAULT 'embedding',     -- 'embedding', 'vlm', or 'user'
    PRIMARY KEY (scene_id_a, scene_id_b, relationship)
);

-- Transcript segments linked to scenes
CREATE TABLE scene_transcripts (
    scene_id TEXT NOT NULL REFERENCES scenes(scene_id),
    speaker TEXT,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    text TEXT NOT NULL,
    FOREIGN KEY (scene_id) REFERENCES scenes(scene_id)
);

-- CLIP embeddings for similarity search
CREATE TABLE scene_embeddings (
    scene_id TEXT PRIMARY KEY REFERENCES scenes(scene_id),
    embedding BLOB NOT NULL              -- Float32Array, 512 dimensions
);

-- User corrections (used as few-shot examples for subsequent classification)
CREATE TABLE corrections (
    correction_id INTEGER PRIMARY KEY AUTOINCREMENT,
    scene_id TEXT NOT NULL REFERENCES scenes(scene_id),
    field_name TEXT NOT NULL,
    original_value TEXT NOT NULL,
    corrected_value TEXT NOT NULL,
    corrected_at TEXT NOT NULL            -- ISO 8601
);
```

### 5.2 Subagent Classification

The Planner dispatches per-clip cataloging to lightweight subagents. Each subagent receives a narrowly scoped task and returns structured catalog entries.

**Subagent context payload:**

```
┌──────────────────────────────────────────────────┐
│  CATALOG SUBAGENT CONTEXT                        │
│                                                  │
│  1. Taxonomy schema (from project_brief.json)    │
│  2. Per-file grid image (grid.jpg)               │
│  3. Scene manifest (scenes.json)                 │
│  4. Audio peaks (audio_peaks.json)               │
│  5. Transcript segments (transcript.json)        │
│  6. User corrections from prior clips            │
│     (few-shot examples, max 10)                  │
│                                                  │
│  Does NOT receive:                               │
│  - Other clips' data                             │
│  - The EDL                                       │
│  - The full project brief                        │
│  - SKILL.md files (no rendering)                 │
└──────────────────────────────────────────────────┘
```

**Subagent system prompt:**

> You are a footage logging assistant. You analyze video clips and classify each scene according to a provided taxonomy. For each scene in the grid, output a JSON array of classification entries. Use the taxonomy fields and values provided. If a scene contains an action or category not in the taxonomy, flag it with `"proposed_new_value": true`. Include a brief free-text description for each scene. You do not edit video. You only classify.

**Subagent output format:**

```json
{
  "source_id": "src_07",
  "classifications": [
    {
      "scene_index": 0,
      "taxonomy_tags": {
        "trick_type": "kickflip",
        "obstacle": "5_stair",
        "outcome": "clean"
      },
      "auto_tags": ["outdoor", "daytime", "single_skater", "wide_angle"],
      "description": "Skater approaches a 5-stair from the left, lands a clean kickflip.",
      "proposed_new_values": []
    },
    {
      "scene_index": 1,
      "taxonomy_tags": {
        "trick_type": "noseslide",
        "obstacle": "ledge",
        "outcome": "bail"
      },
      "auto_tags": ["outdoor", "daytime", "single_skater", "close_up"],
      "description": "Skater attempts a noseslide on a marble ledge, slides off early.",
      "proposed_new_values": [
        {"field": "trick_type", "value": "noseslide", "reason": "Not in current taxonomy"}
      ]
    }
  ]
}
```

**Model selection:** Catalog subagents can run on a 7B VLM. The task is well-constrained (classify against a known schema), the context is small (single clip grid + taxonomy), and throughput matters more than peak reasoning ability. The Planner itself should run on the larger model (72B or API) for project-level reasoning.

**Proposed new values:** When a subagent encounters content outside the taxonomy, it flags the proposed value. The Planner batches these proposals and presents them to the user: *"The agent found 'noseslide' and 'crooked grind' in your footage, which aren't in the current trick list. Add them? (y/N)"*. Approved values are added to the taxonomy and retroactively applied if other scenes were tentatively tagged with them.

### 5.3 User Review and Corrections

After the cataloging pass completes, the Planner presents a summary for user review. This is not a dump of the full database — the Planner surfaces the most useful views.

**Presentation formats:**

- **By taxonomy field:** "I found 12 kickflips, 8 heelflips, 4 ollies, 3 unclassified tricks."
- **By outcome:** "23 clean makes, 14 bails, 6 sketchy landings."
- **Low-confidence entries:** "I'm unsure about 5 scenes — here are frame grids for those."
- **Proposed new values:** "I'd like to add 'noseslide' and 'crooked grind' to the trick types."

The user can correct any classification:

> User: "Scene 3 in clip 7 isn't a kickflip, it's a hardflip."

The Planner updates `scene_tags`, writes a correction to the `corrections` table, and uses accumulated corrections as few-shot examples for any remaining unclassified clips. If a pattern emerges (the user corrects the same misclassification multiple times), the Planner can re-run the affected subagents with the correction examples to improve accuracy.

---

## 6. Cross-Clip Analysis

This is where the Planner builds a holistic understanding of the project's source material — identifying relationships across files that no individual clip analysis can reveal.

### 6.1 Embedding-Based Similarity Clustering

After all clips are ingested and embeddings are generated, the Planner runs a similarity pass:

1. **Retrieve all embeddings** from `scene_embeddings` table.
2. **Compute pairwise cosine similarity** across all scene pairs. With N scenes, this is N×(N-1)/2 comparisons — for 500 scenes, ~125,000 comparisons. Each comparison is a dot product on 512-dimensional vectors, completing in microseconds. The full pass runs in under a second.
3. **Cluster by similarity threshold.** Pairs with cosine similarity > 0.85 are grouped into clusters. Each cluster represents scenes that are visually similar — likely the same location, same framing, or same setup.
4. **Write relationships** to `scene_relationships` table with `source: 'embedding'` and the similarity score.

**Cluster interpretation heuristics:**

| Pattern | Likely Meaning | Relationship Label |
|---|---|---|
| High similarity, same source, adjacent scenes | Continuation of same shot | `same_shot_continuation` |
| High similarity, same source, non-adjacent | Return to same setup | `same_setup_revisited` |
| High similarity, different sources | Same location, different session/angle | `same_spot` |
| High similarity, different sources, close timestamps | Multi-camera coverage of same moment | `multi_angle` |

These heuristics are applied programmatically in the extension. The Planner VLM then reviews ambiguous clusters using the overview grid.

### 6.2 Overview Grid

The overview grid gives the Planner VLM a birds-eye view of all source material in a single image.

**Construction:**

1. Select one representative frame per source file — the midpoint frame of the longest scene, or the first scene if durations are equal.
2. If the project has more than 60 source files, select one frame per file. If fewer, select up to 2 frames per file (first and last scenes) to show visual range.
3. Stitch into a grid using `magickwand.js` with source filename and duration overlaid on each cell.
4. Save as `overview_grid.jpg` in the project workspace.

**Hard cap:** 80 frames in the overview grid. Beyond this, the Planner works from the catalog database and embedding clusters rather than visual overview.

**Usage:** The overview grid is injected into the Planner's context when it needs to reason about the project holistically — proposing the EDL structure, identifying thematic groupings, or verifying embedding clusters. It is **not** used for per-scene classification (that's the subagent's job with per-file grids).

### 6.3 VLM-Assisted Relationship Refinement

After the embedding pass produces initial clusters, the Planner VLM can refine them. The Planner is shown a grid of frames from a single cluster and asked to characterize the relationship:

> "These 5 scenes were flagged as visually similar. Are they: (a) the same location from similar angles, (b) multiple attempts at the same trick/action, (c) different locations that happen to look similar, or (d) something else? Describe the relationship briefly."

This step is optional and runs only for clusters that the Planner deems important for narrative planning. For a 40-clip skate video, this might mean reviewing 8-12 clusters. For a wedding video with clear location changes, embedding clustering alone may be sufficient.

---

## 7. The Edit Decision List (EDL)

The EDL is the central artifact that bridges the Planner and Executor. It is both a human-readable project document and a machine-consumable work order.

### 7.1 EDL Schema

```json
{
  "project": {
    "title": "Downtown Skate Session",
    "brief": "Build from simple tricks to the hardest line. End with the 10-stair kickflip.",
    "target_duration": "00:03:00",
    "output_platform": "youtube",
    "output_preset": "h264_high",
    "aspect_ratio": "16:9"
  },
  "sequence": [
    {
      "id": "cut_01",
      "source_id": "src_03",
      "scene_id": "src_03_scene_02",
      "start": "00:00:41.200",
      "end": "00:00:46.800",
      "label": "Opening — ollie over fire hydrant",
      "taxonomy_snapshot": {
        "trick_type": "ollie",
        "obstacle": "gap",
        "outcome": "clean"
      },
      "transcript_excerpt": null,
      "intent": {
        "intent_class": "INTENT_STYLISTIC",
        "notes": "Simple opener to establish the vibe."
      },
      "effects": [],
      "transition_in": null,
      "transition_out": {"type": "xfade", "duration": 0.3}
    },
    {
      "id": "cut_02",
      "source_id": "src_07",
      "scene_id": "src_07_scene_03",
      "start": "00:00:42.100",
      "end": "00:00:47.800",
      "label": "Kickflip down 5-stair",
      "taxonomy_snapshot": {
        "trick_type": "kickflip",
        "obstacle": "5_stair",
        "outcome": "clean"
      },
      "transcript_excerpt": null,
      "intent": {
        "intent_class": "INTENT_CENTER",
        "notes": "Keep the skater centered for impact."
      },
      "effects": [{"type": "vignette"}],
      "transition_in": {"type": "xfade", "duration": 0.3},
      "transition_out": {"type": "cut"}
    }
  ],
  "audio": {
    "music_track": null,
    "mix_strategy": "natural_sound",
    "normalize_lufs": -14
  },
  "captions": {
    "generate": false
  },
  "version": 1,
  "last_modified": "2026-03-01T14:30:00Z"
}
```

**Key design decisions:**

- **`scene_id` references** link each cut back to the catalog. The Executor can look up the source file, workspace path, and any metadata it needs from the catalog via this reference.
- **`taxonomy_snapshot`** embeds the relevant tags at the time the EDL was authored. This ensures the EDL is self-documenting — a human reader can understand the sequence without querying the database.
- **`transcript_excerpt`** is included when the cut is dialogue-driven, giving the user readable context during sequence review.
- **`intent`** uses the same intent classes defined in the Executor spec. The Executor's verification pipeline (MediaPipe for geometric, VLM for stylistic) applies unchanged.
- **`version`** increments on every modification. The Planner maintains a changelog in conversation but the EDL file itself only holds the current state.

### 7.2 EDL Authoring Workflow

The Planner builds the EDL through conversation with the user, querying the catalog to find the right material.

**Example interaction:**

> **User:** Start with something simple to set the tone, then build to harder tricks. End with the 10-stair kickflip.
>
> **Planner:** *[Queries catalog: `SELECT * FROM scenes JOIN scene_tags ON ... WHERE outcome = 'clean' ORDER BY ...`]*
>
> I've organized your clean makes by estimated difficulty. Here's my proposed sequence:
>
> 1. **Ollie over fire hydrant** (src_03, 5.6s) — Simple opener
> 2. **Kickflip down 5-stair** (src_07, 5.7s) — Steps up the difficulty
> 3. **Boardslide on the handrail** (src_15, 4.2s) — Introduces rail tricks
> 4. **Tre flip over the gap** (src_22, 3.8s) — Technical peak
> 5. **Kickflip down 10-stair** (src_38, 6.1s) — Closer, as requested
>
> Total: ~25.4s with transitions. Your target is 3:00 — want me to add more clips, or extend these with approach/roll-away footage?

The user steers, the Planner revises, and the EDL evolves through conversation.

### 7.3 Dialogue-Driven EDL Authoring

For speech-heavy content (interviews, vlogs, presentations), the Planner queries the transcript data to build the sequence around what's being said:

> **User:** Start with when she introduces the team, skip the part about the budget, and end with the product demo.
>
> **Planner:** *[Queries `scene_transcripts` for keyword matches, reviews context]*
>
> Found it. She introduces the team starting at 02:14 in clip 1 — "I want you to meet the people who made this possible." The budget discussion runs from 04:30 to 06:15. The product demo starts at 08:22 with "Let me show you how it actually works."
>
> Proposed sequence:
> 1. **Team introduction** (src_01, 02:14–04:28) — Everything before the budget section
> 2. **Product demo** (src_01, 08:22–11:45) — Through the end of the live walkthrough
>
> Total: ~5:37. Want me to trim these tighter or add B-roll between sections?

### 7.4 EDL Modification Operations

The Planner supports these modification operations on the EDL, expressed through natural language:

| User Intent | Planner Action |
|---|---|
| "Move the demo before the intro" | Reorder `sequence` array entries |
| "The closing is too long" | Propose new trim points for the final cut |
| "Add a transition between cuts 2 and 3" | Insert `transition_out` / `transition_in` fields |
| "Use the angle from clip 12 instead" | Query `scene_relationships` for same-moment coverage, swap `source_id` and `scene_id` |
| "Add captions" | Set `captions.generate: true`, configure style |
| "Center the skater in cut 4" | Update `intent.intent_class` to `INTENT_CENTER` |
| "Add 2 more clips in the middle to build tension" | Query catalog by difficulty/taxonomy, propose insertions |
| "Remove all the bail footage" | Query `scene_tags` for `outcome = 'bail'`, remove matching cuts |

Each modification increments the EDL version.

---

## 8. Executor Delegation

### 8.1 The Subagent Contract

The Planner invokes the Executor as a `pi` subagent, passing discrete work orders derived from the EDL. The Executor never sees the full EDL or the project brief — it receives only what it needs for a single rendering task.

**Work order format:**

```json
{
  "task": "render_cut",
  "cut_id": "cut_02",
  "source_file": "/path/to/src_07/skateboarding_raw.mp4",
  "start": "00:00:42.100",
  "end": "00:00:47.800",
  "intent": {
    "intent_class": "INTENT_CENTER",
    "notes": "Keep the skater centered for impact."
  },
  "effects": [{"type": "vignette"}],
  "transition_out": {"type": "xfade", "duration": 0.3},
  "output_path": "/tmp/agent_renders/project_downtown/cut_02.mp4",
  "output_preset": "h264_high"
}
```

**Executor response:**

```json
{
  "cut_id": "cut_02",
  "status": "success",
  "output_path": "/tmp/agent_renders/project_downtown/cut_02.mp4",
  "duration": "00:00:05.700",
  "verification": {
    "intent_class": "INTENT_CENTER",
    "result": "pass",
    "face_centroid": {"x_pct": 49.2, "y_pct": 51.8}
  }
}
```

### 8.2 Rendering Strategy

The Planner has two strategies for rendering the EDL:

**Per-cut rendering (default for complex projects):**

Each cut is rendered individually via `executeWorkOrder()`, which calls `renderStructured()` directly — bypassing the full `executorLoop()` since work orders are already concrete timelines that don't need VLM planning. This isolates failures — if cut 5 fails, cuts 1-4 are preserved. `executeAllWorkOrders()` processes cuts sequentially and stops on the first critical failure. After all cuts are rendered, a final concatenation pass assembles them via `assembleFinalOutput()`.

**Full-sequence rendering (for simple projects):**

If the EDL consists entirely of standard operations (trims + concatenation + transitions) with no per-cut geometric intents, the Planner can translate the entire EDL into a single `StructuredTimeline` and render it in one pass. `selectRenderingStrategy(edl)` returns `'full_sequence'` in this case. This is faster but provides less granular error recovery.

The Planner selects the strategy based on project complexity. If any cut has a geometric `intent_class` (not `INTENT_STYLISTIC`), `selectRenderingStrategy()` returns `'per_cut'` and per-cut rendering is mandatory (BlazeFace ONNX verification must run per-cut).

### 8.3 Final Assembly

After all cuts are rendered and verified, the Planner dispatches a final assembly job via `assembleFinalOutput()`:

1. **Concatenation:** All rendered cuts are joined in sequence order with specified transitions. A `StructuredTimeline` is built from the rendered cut files and passed to `renderStructured()` — the same Tier A renderer used by the Executor.
2. **Global audio normalization:** If `audio.normalize_lufs` is set, the assembly applies loudness normalization via ffmpeg's `loudnorm` filter (`loudnorm=I={lufs}:LRA=11:TP=-1`).
3. **Music underlay:** If `audio.music_track` is specified, it's mixed under the edit via `amix` with `volume=0.3` on the music track.
4. **Caption generation:** If `captions.generate` is true, `generateSRT()` compiles transcript segments from the catalog, adjusting timestamps to match the EDL's trim points and sequence positions. The function returns an SRT string; the caller writes it to disk.
5. **Output encoding:** Platform-specific encoding via `PRESETS` in `structured.ts` (h264_high, h264_fast, h265_high, prores, copy).

### 8.4 Post-Render Review

After the final assembly renders, `extractReviewFrames()` extracts one frame per cut at the visual midpoint via ffmpeg. `buildReviewGrid()` stitches these into a grid using the same `stitchGrid()` function from the Executor's context assembly module, with cut labels as overlays. `presentReview()` returns a text summary with per-cut duration and intent class. The user can approve the final output or request revisions, which loop back to EDL modification (§7.4).

---

## 9. Multi-Session Continuity

### 9.1 Session Recovery

The Planner is designed to survive terminal closures, context window exhaustion, and multi-day workflows. All project state lives on disk, not in conversation history.

**On session start**, the Planner:

1. Checks for an existing project workspace.
2. If found, reads `project_brief.json`, queries `catalog.db` for project statistics (source count, scene count, cataloged percentage, EDL version), and reads `edl.json`.
3. Presents a status summary: *"Resuming project 'Downtown Skate Session'. 38/40 clips cataloged, EDL v3 has 12 cuts (2:47 total). Last session ended during assembly. Where would you like to pick up?"*

### 9.2 Context Window Management

The Planner's context window is its scarcest resource. The management strategy:

- **Always in context:** Project brief (small), current EDL (medium), and any user messages from the current session.
- **Loaded on demand:** Catalog query results (pulled from SQLite as needed), overview grid (loaded for assembly planning), per-clip grids (loaded only for specific clip review).
- **Never in context:** Raw source files, individual frame images, full transcripts. These are accessed through the database or per-file workspaces as needed.

The key insight is that the catalog database is the Planner's external memory. Instead of holding 500 scene descriptions in the context window, the Planner writes a SQLite query to retrieve the 15 scenes it actually needs for the current decision. This keeps the context clean and allows the Planner to reason about projects far larger than any context window could hold.

### 9.3 Staleness and Source Changes

If the user adds new source files to an in-progress project:

1. The Planner ingests the new files (full heuristic + embedding pass).
2. The Planner re-runs the embedding similarity pass against existing scenes to integrate new footage into relationship clusters.
3. The catalog is updated. The EDL is not automatically modified — the Planner informs the user of the new material and asks whether it should be incorporated.

If the user modifies or replaces a source file that's already in the EDL:

1. The fast hash detects the change (new hash ≠ stored hash for the same filename).
2. The Planner flags all EDL cuts referencing that source: *"Source file 'clip_07.mp4' has changed. 3 cuts in the EDL reference it. Re-ingest and re-catalog? This may invalidate existing trim points."*
3. On user approval, the file is re-ingested, re-cataloged, and the Planner reviews the affected EDL entries for consistency.

---

## 10. Planner System Prompt

The `AGENTS.md` for the Planner agent:

> You are a creative video editor and project manager. You help users plan and assemble video projects from raw footage.
>
> **Your capabilities:**
> - Interview users about their footage and creative vision
> - Define classification taxonomies for footage logging
> - Dispatch catalog subagents to classify footage against the taxonomy
> - Query the project catalog (SQLite) to find scenes matching criteria
> - Reason about cross-clip relationships using the overview grid and embedding clusters
> - Author and revise Edit Decision Lists through conversation
> - Delegate rendering tasks to the Executor subagent
> - Review rendered output and iterate
>
> **Your constraints:**
> - You never render video yourself. All rendering is delegated to the Executor.
> - You never generate ffmpeg, ImageMagick, or other CLI commands.
> - You always catalog footage before proposing an EDL.
> - You always present your proposed EDL to the user before dispatching rendering.
> - You use the catalog database as your external memory — query it rather than trying to hold all scene data in context.
>
> **Project state:**
> - Brief and taxonomy: `project_brief.json`
> - Catalog: `catalog.db` (query via SQL)
> - Current sequence: `edl.json`
> - Source workspaces: `sources/media_<hash>/`
>
> When resuming an existing project, read the project state and present a status summary before asking the user what they'd like to do next.

---

## Appendix: Known Limitations & Future Work

- **Taxonomy quality depends on the interview.** If the user provides a vague brief, the taxonomy will be loose and the catalog less useful. The Planner should gently push for specificity during the interview, but can't force it. Future work could include domain-specific taxonomy templates (skate video, wedding, corporate, vlog) that provide sensible defaults.
- **CLIP embeddings have blind spots.** CLIP is trained on image-text pairs and excels at semantic similarity, but it may miss domain-specific visual distinctions (e.g., two different skateboard tricks at the same spot may have high embedding similarity despite being taxonomically distinct). The taxonomy-based classification handles this, but the embedding clusters should always be treated as suggestions, not ground truth.
- **Subagent classification accuracy on 7B models.** Per-clip classification on a smaller model will have a higher error rate than the 72B model. The correction mechanism (few-shot learning from user fixes) mitigates this over the course of a project, but the first few clips may require more user intervention. Benchmarking classification accuracy across model sizes for different content types is important future work.
- **Speakr dependency is external.** If the Speakr instance is slow, unreliable, or unavailable, the ingestion pipeline is degraded for speech-heavy content. A future enhancement could integrate `whisper.cpp` via WASM as a local fallback, with Speakr as the preferred path for diarization quality.
- **Cross-clip temporal reasoning.** The system can detect visual similarity across clips but cannot currently infer temporal ordering from visual cues alone (e.g., "this clip was filmed before that one because the shadows are shorter"). This would require time-of-day estimation from visual features — tractable but not in scope for v1.
- **Real-time collaborative editing.** The current architecture assumes a single user. Multi-user access to the same project workspace (concurrent EDL editing, parallel review) would require locking mechanisms on `catalog.db` and `edl.json`. SQLite's write-ahead logging (WAL mode) supports concurrent readers but only one writer.
