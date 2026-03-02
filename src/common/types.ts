// ─── Intent Classes ──────────────────────────────────────────────
export type IntentClass =
  | 'INTENT_CENTER'
  | 'INTENT_THIRDS'
  | 'INTENT_HEADROOM'
  | 'INTENT_STYLISTIC';

export interface Intent {
  intent_class: IntentClass;
  rationale?: string;
  notes?: string;
}

// ─── Geometric Constraints ──────────────────────────────────────
export interface AxisRange {
  min: number;
  max: number;
}

export const GEOMETRIC_CONSTRAINTS: Record<
  Exclude<IntentClass, 'INTENT_STYLISTIC'>,
  { x: AxisRange[]; y: AxisRange[] }
> = {
  INTENT_CENTER: {
    x: [{ min: 0.45, max: 0.55 }],
    y: [{ min: 0.45, max: 0.55 }],
  },
  INTENT_THIRDS: {
    x: [
      { min: 0.28, max: 0.38 },
      { min: 0.62, max: 0.72 },
    ],
    y: [
      { min: 0.28, max: 0.38 },
      { min: 0.62, max: 0.72 },
    ],
  },
  INTENT_HEADROOM: {
    x: [], // unconstrained
    y: [{ min: 0, max: 0.20 }],
  },
};

// ─── Heuristic Outputs ──────────────────────────────────────────
export interface SceneBoundary {
  index: number;
  start: string; // HH:MM:SS.mmm
  end: string;
  duration_seconds: number;
  midframe_timestamp: string;
}

export interface AudioPeak {
  timestamp: string; // HH:MM:SS.mmm
  type: 'transient' | 'sustained';
  amplitude: number;
}

// ─── Context Assembly ───────────────────────────────────────────
export interface FrameInfo {
  grid_position: number;
  timestamp: string;
  scene_index: number;
}

export interface TimelineManifest {
  media: string;
  resolution: string;
  duration: string;
  codec: string;
  fps: number;
  scenes: Array<{
    index: number;
    start: string;
    end: string;
    midframe_grid_pos: number;
  }>;
  audio_peaks: AudioPeak[];
  frames_provided: FrameInfo[];
}

// ─── Execution Tiers ────────────────────────────────────────────
export type ExecutionTier = 'structured' | 'raw_cli';

export interface StructuredTimeline {
  execution_tier: 'structured';
  timeline: Array<{
    file: string;
    start: string;
    end: string;
    transition?: { type: string; duration: number };
    volume?: number;
  }>;
  filters?: Record<string, boolean | string | number>;
  output_preset?: string;
}

export interface RawCLIExecution {
  execution_tier: 'raw_cli';
  commands: string[];
}

export type VLMExecution = StructuredTimeline | RawCLIExecution;

// ─── Workspace & Meta ───────────────────────────────────────────
export interface WorkspaceMeta {
  created_at: string; // ISO 8601
  source_hash: string;
  source_filename: string;
  extension_version: string;
}

// ─── Sanity Check Results ───────────────────────────────────────
export interface SanityCheckResult {
  check: string;
  passed: boolean;
  message: string;
}

// ─── Verification ───────────────────────────────────────────────
export interface VerificationResult {
  intent_class: IntentClass;
  result: 'pass' | 'fail';
  face_centroid?: { x_pct: number; y_pct: number };
  pixel_delta?: { x_px: number; y_px: number };
  message?: string;
}

// ─── Work Orders (Planner → Executor) ───────────────────────────
export interface WorkOrder {
  task: 'render_cut';
  cut_id: string;
  source_file: string;
  start: string;
  end: string;
  intent: Intent;
  effects: Array<{ type: string;[key: string]: unknown }>;
  transition_out?: { type: string; duration: number };
  output_path: string;
  output_preset: string;
}

export interface ExecutorResponse {
  cut_id: string;
  status: 'success' | 'failure';
  output_path?: string;
  duration?: string;
  verification?: VerificationResult;
  error?: string;
}

// ─── EDL Schema ─────────────────────────────────────────────────
export interface EDLProject {
  title: string;
  brief: string;
  target_duration: string;
  output_platform: string;
  output_preset: string;
  aspect_ratio: string;
}

export interface EDLCut {
  id: string;
  source_id: string;
  scene_id: string;
  start: string;
  end: string;
  label: string;
  taxonomy_snapshot: Record<string, string>;
  transcript_excerpt: string | null;
  intent: Intent;
  effects: Array<{ type: string;[key: string]: unknown }>;
  transition_in: { type: string; duration: number } | null;
  transition_out: { type: string; duration: number } | null;
}

export interface EDL {
  project: EDLProject;
  sequence: EDLCut[];
  audio: {
    music_track: string | null;
    mix_strategy: string;
    normalize_lufs: number;
  };
  captions: {
    generate: boolean;
    style?: string;
  };
  version: number;
  last_modified: string;
}

// ─── Taxonomy ───────────────────────────────────────────────────
export interface TaxonomyField {
  name: string;
  type: 'enum' | 'free_text';
  values?: string[];
  extensible?: boolean;
  required: boolean;
}

export interface ProjectBrief {
  project_type: string;
  target_duration: string;
  output_platform: string;
  creative_brief: string;
  taxonomy: { fields: TaxonomyField[] };
  audio_direction?: string;
  caption_requirements?: string;
  must_include?: string[];
  must_exclude?: string[];
}

// ─── Transcript ─────────────────────────────────────────────────
export interface TranscriptWord {
  word: string;
  start: string;
  end: string;
}

export interface TranscriptSegment {
  speaker: string;
  start: string;
  end: string;
  text: string;
  words: TranscriptWord[];
}

export interface Transcript {
  source_id: string;
  language: string;
  speech_detected: boolean;
  segments: TranscriptSegment[];
}

// ─── Catalog Subagent ───────────────────────────────────────────
export interface SceneClassification {
  scene_index: number;
  taxonomy_tags: Record<string, string>;
  auto_tags: string[];
  description: string;
  proposed_new_values: Array<{
    field: string;
    value: string;
    reason: string;
  }>;
}

export interface CatalogSubagentOutput {
  source_id: string;
  classifications: SceneClassification[];
}

// ─── Config ─────────────────────────────────────────────────────
export interface AgentConfig {
  scene_detection: {
    sensitivity: number;
    min_scene_duration: number;
  };
  audio_peaks: {
    sustained_window: number;
    sustained_threshold: number;
    transient_window: number;
    transient_threshold: number;
    dedup_interval: number;
  };
  max_frames: number;
  max_parallel_ingest: number;
  workspace_staleness_days: number;
  speakr_endpoint?: string;
  speakr_token?: string;
  vlm_endpoint?: string;
  vlm_model?: string;
  vlm_api_key?: string;
  output_dir: string;
}

// ─── Session & Recovery ─────────────────────────────────────────
export interface ProjectSummary {
  id: string;
  name: string;
  created_at: string;
}

export interface ProjectStatus {
  project: ProjectSummary;
  source_count: number;
  scene_count: number;
  cataloged_count: number;
  edl_version: number | null;
  edl_cut_count: number;
  edl_total_duration: string | null;
  last_modified: string;
}

export interface SessionContext {
  brief: ProjectBrief | null;
  edl: EDL | null;
  stats: ProjectStatus;
}

export interface CatalogQuery {
  tags?: Record<string, string>;
  transcript_search?: string;
  limit?: number;
}

export interface CatalogSlice {
  scenes: import('../planner/catalog/queries.js').SceneRow[];
  total_matching: number;
}

export interface CatalogSummary {
  source_count: number;
  scene_count: number;
  cataloged_pct: number;
  tag_distribution: import('../planner/catalog/queries.js').TagSummaryRow[];
}

export interface SourceChange {
  filename: string;
  status: 'added' | 'modified' | 'missing';
  old_hash?: string;
  new_hash?: string;
  affected_cuts?: number;
}

export interface SourceChangeReport {
  changes: SourceChange[];
  has_breaking_changes: boolean;
}

export const DEFAULT_CONFIG: AgentConfig = {
  scene_detection: {
    sensitivity: 0.4,
    min_scene_duration: 2.0,
  },
  audio_peaks: {
    sustained_window: 4000,
    sustained_threshold: 0.15,
    transient_window: 400,
    transient_threshold: 0.40,
    dedup_interval: 1.0,
  },
  max_frames: 60,
  max_parallel_ingest: 4,
  workspace_staleness_days: 7,
  output_dir: '/tmp/agent_renders',
};
