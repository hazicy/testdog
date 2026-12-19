import { z } from 'zod';
import type { ModelClient } from '@testdog/ai/llm/contracts';

type HTTPConfig = {
  apiKey: string;
  endpoint: string;
  model: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
};

async function post(config: HTTPConfig, body: unknown, signal: AbortSignal): Promise<unknown> {
  if (!config.apiKey) throw new Error('Model API key is required');
  const response = await (config.fetch ?? fetch)(config.endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(config.timeoutMs ?? 30000)]),
    redirect: 'error',
  });

  if (!response.ok)
    throw Object.assign(new Error(`Model HTTP ${response.status}`), { status: response.status });

  return response.json();
}

/** Uses the existing ModelClient boundary so Jev shares run budgets and model-call persistence. */
export function createJevModelClient(
  config: Omit<HTTPConfig, 'endpoint' | 'model'> & { endpoint?: string; model?: string },
): ModelClient {
  return {
    async generate(params) {
      if (params.provider !== 'jev') throw new Error('Expected a Jev request');
      const content = params.messages[0]?.content;

      if (!content || Array.isArray(content) || content.type !== 'text')
        throw new Error('Expected structured Jev input');
      const body = z
        .object({ state: z.unknown(), questions: z.record(z.string(), z.unknown()) })
        .parse(JSON.parse(content.text));
      const model = config.model ?? 'jev-1.14.0';
      const data = z
        .object({
          model: z.string().optional(),
          answers: z.record(z.string(), z.unknown()),
          usage: z
            .object({
              input_tokens: z.number().nonnegative(),
              output_tokens: z.number().nonnegative(),
            })
            .optional(),
        })
        .parse(
          await post(
            {
              ...config,
              endpoint: config.endpoint ?? 'https://api.typesafe.ai/v1/systemone',
              model,
            },
            { ...body, model },
            params.signal ?? new AbortController().signal,
          ),
        );

      return {
        role: 'assistant',
        content: { type: 'text', text: JSON.stringify(data) },
        toolCalls: [],
        outputFormat: 'json_schema',
        model: data.model ?? model,
        ...(data.usage
          ? {
              usage: {
                inputTokens: data.usage.input_tokens,
                outputTokens: data.usage.output_tokens,
              },
            }
          : {}),
      };
    },
  };
}
