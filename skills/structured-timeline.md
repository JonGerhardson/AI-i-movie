# Structured Timeline Skill (Tier A)

## Schema

```typescript
interface StructuredTimeline {
  execution_tier: "structured";
  timeline: Array<{
    file: string;        // Absolute path to source file
    start: string;       // HH:MM:SS.mmm or seconds
    end: string;         // HH:MM:SS.mmm or seconds
    transition?: {
      type: string;      // xfade transition name
      duration: number;  // seconds
    };
  }>;
  filters?: Record<string, boolean | string | number>;
  output_preset?: string;
}
```

## Supported Transitions

The `transition.type` maps to ffmpeg's `xfade` transition parameter:
- `fade` — simple fade
- `wipeleft`, `wiperight`, `wipeup`, `wipedown`
- `slideleft`, `slideright`, `slideup`, `slidedown`
- `dissolve`
- `pixelize`
- `diagtl`, `diagtr`, `diagbl`, `diagbr` — diagonal wipes

Transition is applied BETWEEN the current segment and the next. The last segment should not have a transition.

## Supported Filters

Filters are applied as a chain after concatenation:
- `vignette: true` — default vignette
- `eq: "brightness=0.06:saturation=1.2"` — brightness/saturation adjustment
- `colorbalance: "rs=0.1:gs=-0.1:bs=0.1"` — color grading
- `unsharp: "5:5:1.0:5:5:0.0"` — sharpening

## Output Presets

| Preset | Description |
|---|---|
| `h264_high` | libx264, slow preset, CRF 18, AAC 192k |
| `h264_fast` | libx264, fast preset, CRF 22, AAC 128k |
| `h265_high` | libx265, slow preset, CRF 22, AAC 192k |
| `prores` | ProRes 422 HQ, PCM audio |
| `copy` | Stream copy (no re-encode) |

## Examples

### Single trim
```json
{
  "execution_tier": "structured",
  "timeline": [
    {"file": "/path/to/video.mp4", "start": "00:00:12", "end": "00:00:18"}
  ],
  "output_preset": "h264_high"
}
```

### Multi-segment with transitions
```json
{
  "execution_tier": "structured",
  "timeline": [
    {"file": "/path/to/video.mp4", "start": "00:00:12", "end": "00:00:15", "transition": {"type": "fade", "duration": 0.5}},
    {"file": "/path/to/video.mp4", "start": "00:01:22", "end": "00:01:28", "transition": {"type": "dissolve", "duration": 0.3}},
    {"file": "/path/to/video.mp4", "start": "00:02:45", "end": "00:02:49"}
  ],
  "filters": {"vignette": true},
  "output_preset": "h264_high"
}
```

## Common Pitfalls

1. **Always use absolute paths** for `file` — relative paths will fail
2. **Do not add a transition to the last segment** — there is no next segment to transition to
3. **Transition duration must be shorter than the shortest adjacent segment** or xfade will fail
4. **Prefer this tier** over raw CLI for any operation it supports — the renderer handles all filter graph wiring deterministically
