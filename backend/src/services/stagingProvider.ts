import { promises as fs } from 'fs';
import path from 'path';

/**
 * Provider abstraction for virtual staging image generation.
 *
 * The rest of the backend only ever sees StagingProvider. That keeps the
 * Gemini REST shape (and its API key) out of the service/controller layers and
 * gives tests a single seam: setStagingProviderForTests().
 */
export interface StagingGenerateInput {
  prompt: string;
  sourceImageUrl: string;
  mimeType: string;
}

export interface StagingGenerateResult {
  buffer: Buffer;
  mimeType: string;
  width?: number;
  height?: number;
}

export interface StagingProvider {
  name: string;
  model: string;
  generate(input: StagingGenerateInput): Promise<StagingGenerateResult>;
}

/**
 * Thrown when the deployment has no image-generation credentials. Callers map
 * this to 503 and must not surface it as a provider failure (502).
 */
export class StagingProviderNotConfiguredError extends Error {
  constructor() {
    super('Virtual staging is not configured for this deployment.');
    this.name = 'StagingProviderNotConfiguredError';
  }
}

/** Any other provider-side problem: network, HTTP error, malformed payload. */
export class StagingProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StagingProviderError';
  }
}

export const GEMINI_STAGING_PROVIDER_NAME = 'gemini';
export const DEFAULT_STAGING_IMAGE_MODEL = 'gemini-2.5-flash-image';

/** backend/uploads, matching the static mount in src/app.ts:130. */
const UPLOADS_ROOT = path.resolve(__dirname, '..', '..', 'uploads');

/** directory that staged output is written to; served as /uploads/staging/* */
export const STAGING_OUTPUT_DIR = path.join(UPLOADS_ROOT, 'staging');

const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const SOURCE_FETCH_TIMEOUT_MS = 30_000;
const GENERATION_TIMEOUT_MS = 120_000;

function mimeTypeForFilename(filename: string): string | undefined {
  const extension = path.extname(filename).toLowerCase();
  switch (extension) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.heic':
      return 'image/heic';
    default:
      return undefined;
  }
}

function stripQueryAndHash(url: string): string {
  const queryIndex = url.search(/[?#]/);
  return queryIndex === -1 ? url : url.slice(0, queryIndex);
}

/**
 * Read a source photograph. RentalImage.url is always /uploads/<file>, which is
 * a path on this host, but the abstraction also accepts http(s) URLs so an
 * object-storage/CDN migration does not require touching the staging service.
 */
async function loadSourceImage(
  sourceImageUrl: string,
  declaredMimeType: string
): Promise<{ buffer: Buffer; mimeType: string }> {
  if (/^https?:\/\//i.test(sourceImageUrl)) {
    const response = await withTimeout(
      (signal) => fetch(sourceImageUrl, { signal }),
      SOURCE_FETCH_TIMEOUT_MS,
      'Timed out fetching the source image.'
    );
    if (!response.ok) {
      throw new StagingProviderError('Could not fetch the source image.');
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length === 0) {
      throw new StagingProviderError('The source image was empty.');
    }
    const headerMimeType = response.headers.get('content-type')?.split(';')[0]?.trim();
    return {
      buffer,
      mimeType: headerMimeType && headerMimeType.startsWith('image/')
        ? headerMimeType
        : mimeTypeForFilename(sourceImageUrl) || declaredMimeType || 'image/jpeg',
    };
  }

  if (sourceImageUrl.startsWith('/uploads/')) {
    const relativePath = stripQueryAndHash(sourceImageUrl).slice('/uploads/'.length);
    if (!relativePath || relativePath.split('/').includes('..')) {
      throw new StagingProviderError('The source image path is invalid.');
    }
    const absolutePath = path.resolve(UPLOADS_ROOT, relativePath);
    const root = path.resolve(UPLOADS_ROOT);
    if (!absolutePath.startsWith(root + path.sep)) {
      throw new StagingProviderError('The source image path is outside the uploads directory.');
    }
    const buffer = await fs.readFile(absolutePath);
    return {
      buffer,
      mimeType: mimeTypeForFilename(absolutePath) || declaredMimeType || 'image/jpeg',
    };
  }

  throw new StagingProviderError('The source image URL is not supported.');
}

/**
 * Run a fetch-like task with an abort deadline. Node aborts produce an
 * AbortError; normalize that to StagingProviderError so the caller's 502 path
 * stays the only place provider failures are handled.
 */
async function withTimeout<T>(
  task: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await task(controller.signal);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new StagingProviderError(timeoutMessage);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

interface GeminiInlineData {
  mimeType?: string;
  mime_type?: string;
  data?: string;
}

interface GeminiPart {
  text?: string;
  inlineData?: GeminiInlineData;
  inline_data?: GeminiInlineData;
}

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: GeminiPart[] } }>;
}

/**
 * Lazily constructed so importing this module never requires GEMINI_API_KEY.
 * The key is read inside generate(), after the PENDING row exists: an
 * unconfigured deployment must leave an auditable BLOCKED attempt rather than
 * reject before anything is recorded.
 */
export class GeminiStagingProvider implements StagingProvider {
  readonly name = GEMINI_STAGING_PROVIDER_NAME;
  readonly model: string;

  constructor(model?: string) {
    this.model = model || process.env.STAGING_IMAGE_MODEL || DEFAULT_STAGING_IMAGE_MODEL;
  }

  async generate(input: StagingGenerateInput): Promise<StagingGenerateResult> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || apiKey.trim() === '') {
      throw new StagingProviderNotConfiguredError();
    }

    const source = await loadSourceImage(input.sourceImageUrl, input.mimeType);
    const body = {
      contents: [
        {
          parts: [
            { text: input.prompt },
            {
              inline_data: {
                mime_type: source.mimeType,
                data: source.buffer.toString('base64'),
              },
            },
          ],
        },
      ],
      generationConfig: { responseModalities: ['IMAGE'] },
    };

    const response = await withTimeout(
      (signal) =>
        fetch(`${GEMINI_ENDPOINT}/${this.model}:generateContent`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            // Header, not ?key=, so the key cannot leak through URL logging.
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify(body),
          signal,
        }),
      GENERATION_TIMEOUT_MS,
      'The staging provider request timed out.'
    );

    if (!response.ok) {
      // Deliberately swallow the response body: it can echo the key for some
      // upstream auth failures, and the client must never see provider text.
      throw new StagingProviderError('The staging provider request failed.');
    }

    let payload: GeminiResponse;
    try {
      payload = (await response.json()) as GeminiResponse;
    } catch {
      throw new StagingProviderError('The staging provider returned an unreadable response.');
    }

    const parts = payload.candidates?.[0]?.content?.parts ?? [];
    let base64Data: string | undefined;
    let responseMimeType: string | undefined;
    for (const part of parts) {
      const inline = part.inlineData ?? part.inline_data;
      if (inline?.data) {
        base64Data = inline.data;
        responseMimeType = inline.mimeType ?? inline.mime_type;
        break;
      }
    }

    if (!base64Data) {
      throw new StagingProviderError('The staging provider returned no image data.');
    }

    const buffer = Buffer.from(base64Data, 'base64');
    if (buffer.length === 0) {
      throw new StagingProviderError('The staging provider returned an empty image.');
    }

    const dimensions = readImageDimensions(buffer);
    return {
      buffer,
      mimeType: responseMimeType || dimensions.mimeType || 'image/png',
      width: dimensions.width,
      height: dimensions.height,
    };
  }
}

/**
 * Internal seam for tests. Passing null restores the real, env-backed
 * provider; the override is module state and therefore process-wide.
 */
let providerOverride: StagingProvider | null = null;

export function setStagingProviderForTests(provider: StagingProvider | null): void {
  providerOverride = provider;
}

let defaultProvider: StagingProvider | null = null;

export function getStagingProvider(): StagingProvider {
  if (providerOverride) {
    return providerOverride;
  }
  if (!defaultProvider) {
    defaultProvider = new GeminiStagingProvider();
  }
  return defaultProvider;
}

export function readImageDimensions(
  buffer: Buffer
): { width?: number; height?: number; mimeType?: 'image/png' | 'image/jpeg' } {
  if (buffer.length >= 24 && buffer.readUInt32BE(0) === 0x89504e47) {
    return {
      width: buffer.readUInt32BE(16),
      height: buffer.readUInt32BE(20),
      mimeType: 'image/png',
    };
  }

  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = buffer[offset + 1];
      // SOF0..SOF15 carry the frame size; DHT/JPG/DAC are not frame headers.
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        return {
          height: buffer.readUInt16BE(offset + 5),
          width: buffer.readUInt16BE(offset + 7),
          mimeType: 'image/jpeg',
        };
      }
      const segmentLength = buffer.readUInt16BE(offset + 2);
      if (segmentLength < 2) {
        break;
      }
      offset += 2 + segmentLength;
    }
    return { mimeType: 'image/jpeg' };
  }

  return {};
}

/**
 * Decide the on-disk extension from the actual bytes, not from what the caller
 * claimed: a mislabeled PNG served as image/jpeg is a broken image in the
 * dashboard. Only png/jpg are produced, matching the stored contract.
 */
export function outputImageFormat(
  buffer: Buffer,
  declaredMimeType: string
): { extension: 'png' | 'jpg'; mimeType: 'image/png' | 'image/jpeg' } {
  const dimensions = readImageDimensions(buffer);
  const mimeType = dimensions.mimeType ?? declaredMimeType;
  if (mimeType === 'image/jpeg') {
    return { extension: 'jpg', mimeType: 'image/jpeg' };
  }
  if (mimeType === 'image/png') {
    return { extension: 'png', mimeType: 'image/png' };
  }
  throw new StagingProviderError('The staging provider returned an unsupported image format.');
}
