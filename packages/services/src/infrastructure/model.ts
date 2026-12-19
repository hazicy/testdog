import type { ModelClient } from '@testdog/ai/llm/contracts';
import { deepseekClient } from '@testdog/ai/llm/deepseek';
import { createJevModelClient } from '@testdog/ai/llm/jev';

export const modelClient: ModelClient = {
  generate(params) {
    if (params.provider === 'jev')
      return createJevModelClient({
        apiKey: process.env.JEV_API_KEY ?? '',
        endpoint: process.env.JEV_ENDPOINT,
        model: process.env.JEV_MODEL,
      }).generate(params);

    return deepseekClient.generate(params);
  },
};
