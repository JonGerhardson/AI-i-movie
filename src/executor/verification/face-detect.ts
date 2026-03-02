import { InferenceSession, Tensor } from 'onnxruntime-node';
import sharp from 'sharp';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODEL_SIZE = 128;
let session: InferenceSession | null = null;

/**
 * Lazily load the BlazeFace ONNX model.
 */
async function getSession(): Promise<InferenceSession> {
  if (session) return session;

  // Resolve model path relative to project root
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const modelPath = join(__dirname, '..', '..', '..', 'models', 'blazeface.onnx');

  session = await InferenceSession.create(modelPath);
  return session;
}

export interface FaceDetection {
  /** Bounding box in normalized [0,1] coordinates */
  box: { y_min: number; x_min: number; y_max: number; x_max: number };
  /** Face centroid as percentage of frame */
  centroid: { x_pct: number; y_pct: number };
}

/**
 * Preprocess an image buffer (JPEG/PNG) into a float32 BCHW tensor
 * normalized to [0, 1] at 128×128.
 */
async function preprocessImage(imageBuffer: Buffer): Promise<Float32Array> {
  const { data, info } = await sharp(imageBuffer)
    .resize(MODEL_SIZE, MODEL_SIZE, { fit: 'fill' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pixels = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const float32 = new Float32Array(3 * MODEL_SIZE * MODEL_SIZE);

  // Convert HWC uint8 → CHW float32 [0,1]
  for (let i = 0; i < MODEL_SIZE * MODEL_SIZE; i++) {
    float32[i] = pixels[i * 3] / 255.0;                          // R
    float32[MODEL_SIZE * MODEL_SIZE + i] = pixels[i * 3 + 1] / 255.0;  // G
    float32[2 * MODEL_SIZE * MODEL_SIZE + i] = pixels[i * 3 + 2] / 255.0; // B
  }

  return float32;
}

/**
 * Detect faces in an image buffer using BlazeFace ONNX model.
 * Returns an array of face detections with bounding boxes and centroids.
 */
export async function detectFaces(imageBuffer: Buffer): Promise<FaceDetection[]> {
  const sess = await getSession();
  const inputData = await preprocessImage(imageBuffer);

  const imageTensor = new Tensor('float32', inputData, [1, 3, MODEL_SIZE, MODEL_SIZE]);
  const confThreshold = new Tensor('float32', [0.5], [1]);
  const maxDetections = new Tensor('int64', BigInt64Array.from([10n]), [1]);
  const iouThreshold = new Tensor('float32', [0.3], [1]);

  const results = await sess.run({
    image: imageTensor,
    conf_threshold: confThreshold,
    max_detections: maxDetections,
    iou_threshold: iouThreshold,
  });

  const boxes = results['selectedBoxes'];
  if (!boxes) return [];

  // Output shape varies:
  //   [1, N, 16] when N > 1 (3D)
  //   [1, 16]    when N = 1 (2D — single detection, batch dim only)
  //   [1, 0, 16] when N = 0 (3D — no detections)
  let numDetections: number;
  if (boxes.dims.length === 3) {
    numDetections = boxes.dims[1];
  } else if (boxes.dims.length === 2 && boxes.dims[1] === 16) {
    numDetections = 1;
  } else {
    return [];
  }
  if (numDetections === 0) return [];

  const data = boxes.data as Float32Array;
  const detections: FaceDetection[] = [];

  for (let i = 0; i < numDetections; i++) {
    const offset = i * 16;
    const y_min = data[offset + 0];
    const x_min = data[offset + 1];
    const y_max = data[offset + 2];
    const x_max = data[offset + 3];

    // Centroid from bounding box center
    const x_pct = (x_min + x_max) / 2;
    const y_pct = (y_min + y_max) / 2;

    detections.push({
      box: { y_min, x_min, y_max, x_max },
      centroid: { x_pct, y_pct },
    });
  }

  return detections;
}
