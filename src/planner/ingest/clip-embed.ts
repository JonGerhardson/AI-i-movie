let pipelineInstance: unknown = null;

async function getExtractor(): Promise<(input: string) => Promise<{ data: Float32Array }>>{
  if (!pipelineInstance) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { pipeline } = await import('@xenova/transformers') as any;
    pipelineInstance = await pipeline('image-feature-extraction', 'Xenova/clip-vit-base-patch32');
  }
  return pipelineInstance as (input: string) => Promise<{ data: Float32Array }>;
}

export async function embedFrame(framePath: string): Promise<Float32Array> {
  const extractor = await getExtractor();
  const result = await extractor(framePath);
  return new Float32Array(result.data);
}

export async function embedScenes(
  scenes: Array<{ sceneId: string; framePath: string }>,
): Promise<Map<string, Float32Array>> {
  const result = new Map<string, Float32Array>();
  for (const { sceneId, framePath } of scenes) {
    result.set(sceneId, await embedFrame(framePath));
  }
  return result;
}
