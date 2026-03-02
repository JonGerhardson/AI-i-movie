import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { getSourceFilePath } from './queries.js';
import type {
  EDL,
  EDLCut,
  WorkOrder,
  ExecutorResponse,
  AgentConfig,
  IntentClass,
} from '../../common/types.js';
import type { VLMAdapter } from '../../common/vlm/adapter.js';
import { renderStructured } from '../../executor/execution/structured.js';
import type { StructuredTimeline } from '../../common/types.js';

const OUTPUT_DIR = '/tmp/agent_renders';

export function generateWorkOrders(edl: EDL, projectPath: string, db: Database.Database): WorkOrder[] {
  return edl.sequence.map((cut) => {
    const filename = getSourceFilePath(db, cut.source_id);
    if (!filename) throw new Error(`Source not found in catalog for cut ${cut.id}: ${cut.source_id}`);

    return {
      task: 'render_cut' as const,
      cut_id: cut.id,
      source_file: join(process.cwd(), filename), // assuming files are in cwd
      start: cut.start,
      end: cut.end,
      intent: cut.intent,
      effects: cut.effects,
      transition_out: cut.transition_out ?? undefined,
      output_path: join(OUTPUT_DIR, `cut_${cut.id}.mp4`),
      output_preset: edl.project.output_preset,
    };
  });
}

export function selectRenderingStrategy(edl: EDL): 'per_cut' | 'full_sequence' {
  const hasGeometric = edl.sequence.some(
    (cut) => cut.intent.intent_class !== 'INTENT_STYLISTIC',
  );
  return hasGeometric ? 'per_cut' : 'full_sequence';
}

export async function executeWorkOrder(
  order: WorkOrder,
  _adapter: VLMAdapter,
  _config: AgentConfig,
): Promise<ExecutorResponse> {
  const timeline: StructuredTimeline = {
    execution_tier: 'structured',
    timeline: [{
      file: order.source_file,
      start: order.start,
      end: order.end,
    }],
    output_preset: order.output_preset,
  };

  try {
    const result = await renderStructured(timeline, `cut_${order.cut_id}.mp4`);
    return {
      cut_id: order.cut_id,
      status: 'success',
      output_path: result.outputPath,
    };
  } catch (err) {
    return {
      cut_id: order.cut_id,
      status: 'failure',
      error: (err as Error).message,
    };
  }
}

export async function executeAllWorkOrders(
  orders: WorkOrder[],
  adapter: VLMAdapter,
  config: AgentConfig,
): Promise<ExecutorResponse[]> {
  const responses: ExecutorResponse[] = [];

  for (const order of orders) {
    const response = await executeWorkOrder(order, adapter, config);
    responses.push(response);

    if (response.status === 'failure') {
      // Stop on critical failure
      break;
    }
  }

  return responses;
}
