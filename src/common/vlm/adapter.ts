import {
  completeSimple,
  type Model,
  type Api,
  type Context,
  type UserMessage,
  type AssistantMessage as PiAssistantMessage,
  type TextContent,
  type ImageContent as PiImageContent,
} from '@mariozechner/pi-ai';
import type { AgentConfig } from '../types.js';

// ─── Types ───────────────────────────────────────────────────────

export interface VLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | VLMContentPart[];
}

export type VLMContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } };

export interface VLMOptions {
  json_mode?: boolean;
  max_tokens?: number;
}

export interface VLMResponse {
  content: string;
  finish_reason: string;
  usage?: { prompt_tokens: number; completion_tokens: number };
}

// ─── Interface ───────────────────────────────────────────────────

export interface VLMAdapter {
  chat(messages: VLMMessage[], options?: VLMOptions): Promise<VLMResponse>;
}

// ─── pi-ai Adapter ──────────────────────────────────────────────

/**
 * Adapter that uses @mariozechner/pi-ai's completeSimple() for VLM calls.
 * Works with any provider pi-ai supports (OpenRouter, OpenAI, Anthropic, etc).
 */
export class PiAIAdapter implements VLMAdapter {
  private model: Model<Api>;

  constructor(model: Model<Api>) {
    this.model = model;
  }

  /**
   * Create from AgentConfig by constructing an OpenAI-compatible model.
   */
  static fromConfig(config: AgentConfig): PiAIAdapter {
    if (!config.vlm_endpoint) {
      throw new Error('vlm_endpoint is required in AgentConfig');
    }
    if (!config.vlm_model) {
      throw new Error('vlm_model is required in AgentConfig');
    }

    const model: Model<'openai-completions'> = {
      id: config.vlm_model,
      name: config.vlm_model,
      api: 'openai-completions',
      provider: 'openrouter',
      baseUrl: config.vlm_endpoint.replace(/\/$/, ''),
      reasoning: false,
      input: ['text', 'image'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 32768,
      maxTokens: 4096,
    };

    return new PiAIAdapter(model);
  }

  async chat(messages: VLMMessage[], options?: VLMOptions): Promise<VLMResponse> {
    // Convert our messages to pi-ai Context format
    let systemPrompt: string | undefined;
    const piMessages: (UserMessage | PiAssistantMessage)[] = [];

    for (const msg of messages) {
      if (msg.role === 'system') {
        systemPrompt = typeof msg.content === 'string'
          ? msg.content
          : msg.content.filter((c) => c.type === 'text').map((c) => (c as { type: 'text'; text: string }).text).join('\n');
      } else if (msg.role === 'user') {
        piMessages.push(convertUserMessage(msg));
      } else if (msg.role === 'assistant') {
        piMessages.push(convertAssistantMessage(msg));
      }
    }

    const context: Context = { systemPrompt, messages: piMessages };

    const result = await completeSimple(this.model, context, {
      maxTokens: options?.max_tokens,
      apiKey: undefined, // use env-based key
    });

    // Extract text from the AssistantMessage content blocks
    const text = result.content
      .filter((c): c is TextContent => c.type === 'text')
      .map((c) => c.text)
      .join('');

    return {
      content: text,
      finish_reason: result.stopReason,
      usage: {
        prompt_tokens: result.usage.input,
        completion_tokens: result.usage.output,
      },
    };
  }
}

function convertUserMessage(msg: VLMMessage): UserMessage {
  if (typeof msg.content === 'string') {
    return { role: 'user', content: msg.content, timestamp: Date.now() };
  }

  const content: (TextContent | PiImageContent)[] = msg.content.map((part) => {
    if (part.type === 'text') {
      return { type: 'text' as const, text: part.text };
    }
    // Convert image_url (with data URI) to pi-ai ImageContent
    const url = part.image_url.url;
    const dataMatch = url.match(/^data:([^;]+);base64,(.+)$/);
    if (dataMatch) {
      return {
        type: 'image' as const,
        data: dataMatch[2],
        mimeType: dataMatch[1],
      };
    }
    // For non-data URIs, pass as text fallback
    return { type: 'text' as const, text: `[Image: ${url}]` };
  });

  return { role: 'user', content, timestamp: Date.now() };
}

function convertAssistantMessage(msg: VLMMessage): PiAssistantMessage {
  const text = typeof msg.content === 'string'
    ? msg.content
    : msg.content.filter((c) => c.type === 'text').map((c) => (c as { type: 'text'; text: string }).text).join('');

  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'openai-completions',
    provider: 'openrouter',
    model: 'unknown',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'stop',
    timestamp: Date.now(),
  };
}

// ─── Stub for Testing ────────────────────────────────────────────

export type StubHandler = (messages: VLMMessage[]) => VLMResponse;

export class StubAdapter implements VLMAdapter {
  private handlers: StubHandler[];
  private callIndex = 0;
  public calls: VLMMessage[][] = [];

  constructor(handlers: StubHandler | StubHandler[]) {
    this.handlers = Array.isArray(handlers) ? handlers : [handlers];
  }

  async chat(messages: VLMMessage[]): Promise<VLMResponse> {
    this.calls.push(messages);
    const handler = this.handlers[Math.min(this.callIndex, this.handlers.length - 1)];
    this.callIndex++;
    return handler(messages);
  }
}
