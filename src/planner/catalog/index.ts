export { openCatalog, openCatalogInMemory, closeCatalog } from './schema.js';
export {
  insertSource,
  insertScenes,
  insertTranscriptSegments,
  insertEmbedding,
  insertClassification,
  insertCorrection,
  getSource,
  getAllSources,
  getScenesForSource,
  getEmbedding,
  getAllEmbeddings,
  getTranscriptForScene,
  getCorrections,
  insertRelationship,
  getRelationships,
  getUncatalogedSources,
  getSceneTagSummary,
  getProjectStats,
  getSourceByFilename,
} from './queries.js';
export type {
  SourceRow,
  SceneRow,
  SceneTranscriptRow,
  EmbeddingRow,
  CorrectionRow,
  RelationshipRow,
  TagSummaryRow,
  ProjectStats,
} from './queries.js';
export { buildSubagentPrompt, buildSubagentPayload, parseClassifications, classifySource, classifyAllSources } from './subagent.js';
export { cosineSimilarity, computeRelationships } from './cross-clip.js';
export { buildOverviewGrid } from './overview-grid.js';
export { buildCatalogSummary, collectProposedValues, presentReview, applyCorrection } from './review.js';
