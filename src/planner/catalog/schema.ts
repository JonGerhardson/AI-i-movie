import Database from 'better-sqlite3';
import { join } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sources (
    source_id TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    file_hash TEXT NOT NULL,
    duration TEXT,
    resolution TEXT,
    codec TEXT,
    fps REAL,
    has_speech INTEGER DEFAULT 0,
    ingested_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scenes (
    scene_id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL REFERENCES sources(source_id),
    scene_index INTEGER NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    duration_seconds REAL NOT NULL,
    midframe_timestamp TEXT,
    grid_position INTEGER,
    vlm_description TEXT,
    cataloged INTEGER DEFAULT 0,
    UNIQUE(source_id, scene_index)
);

CREATE TABLE IF NOT EXISTS scene_tags (
    scene_id TEXT NOT NULL REFERENCES scenes(scene_id),
    field_name TEXT NOT NULL,
    field_value TEXT NOT NULL,
    source TEXT DEFAULT 'vlm',
    PRIMARY KEY (scene_id, field_name)
);

CREATE TABLE IF NOT EXISTS scene_auto_tags (
    scene_id TEXT NOT NULL REFERENCES scenes(scene_id),
    tag TEXT NOT NULL,
    PRIMARY KEY (scene_id, tag)
);

CREATE TABLE IF NOT EXISTS scene_relationships (
    scene_id_a TEXT NOT NULL REFERENCES scenes(scene_id),
    scene_id_b TEXT NOT NULL REFERENCES scenes(scene_id),
    relationship TEXT NOT NULL,
    similarity_score REAL,
    source TEXT DEFAULT 'embedding',
    PRIMARY KEY (scene_id_a, scene_id_b, relationship)
);

CREATE TABLE IF NOT EXISTS scene_transcripts (
    scene_id TEXT NOT NULL REFERENCES scenes(scene_id),
    speaker TEXT,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    text TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scene_embeddings (
    scene_id TEXT PRIMARY KEY REFERENCES scenes(scene_id),
    embedding BLOB NOT NULL
);

CREATE TABLE IF NOT EXISTS corrections (
    correction_id INTEGER PRIMARY KEY AUTOINCREMENT,
    scene_id TEXT NOT NULL REFERENCES scenes(scene_id),
    field_name TEXT NOT NULL,
    original_value TEXT NOT NULL,
    corrected_value TEXT NOT NULL,
    corrected_at TEXT NOT NULL
);
`;

export function openCatalog(projectPath: string): Database.Database {
  const dbPath = join(projectPath, 'catalog.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}

export function openCatalogInMemory(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}

export function closeCatalog(db: Database.Database): void {
  db.close();
}
