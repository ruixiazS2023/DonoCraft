const { Anthropic } = require('@anthropic-ai/sdk');
const { betaZodTool } = require('@anthropic-ai/sdk/helpers/beta/zod');
const { zodOutputFormat } = require('@anthropic-ai/sdk/helpers/zod');
const { z } = require('zod');
const { AgentModelError, classifyModelError } = require('./agent-model.cjs');

const summarySchema = z.object({ summary: z.string().min(1).max(6000) });
const textOf = message => message.content.filter(block => block.type === 'text').map(block => block.text).join('');

function userMessage(input, images) {
  return { role: 'user', content: [{ type: 'text', text: input }, ...images.map(image => {
    const match = /^data:(image\/(?:jpeg|png|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(image);
    if (!match) throw new AgentModelError('unknown', { code: 'invalid_image' });
    return { type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } };
  })] };
}

function assertComplete(message) {
  if (message.stop_reason === 'refusal') throw new AgentModelError('refused');
  if (message.stop_reason === 'max_tokens') throw new AgentModelError('unknown', { code: 'output_limit' });
  if (!message.stop_reason) throw new AgentModelError('broken_stream');
}

function createAnthropicModelAdapter(credentials, { fetchImpl } = {}) {
  const client = new Anthropic({
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
    apiKey: credentials.apiKey, baseURL: credentials.baseUrl.replace(/\/v1\/?$/, ''),
    maxRetries: 0, timeout: 60000, fetchOptions: { redirect: 'error' },
  });
  const structured = async ({ instructions, input, images = [], schema, signal, onUsage = () => {} }) => {
    try {
      const result = await client.messages.parse({
        model: credentials.model, system: instructions, messages: [userMessage(input, images)],
        max_tokens: 6000, output_config: { format: zodOutputFormat(schema) },
      }, { signal });
      const inputTokens = result.usage.input_tokens + (result.usage.cache_creation_input_tokens || 0) + (result.usage.cache_read_input_tokens || 0);
      const outputTokens = result.usage.output_tokens;
      onUsage({ requests: 1, inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, cachedInputTokens: result.usage.cache_read_input_tokens || 0 });
      signal?.throwIfAborted();
      assertComplete(result);
      const output = schema.parse(result.parsed_output);
      return output;
    } catch (error) { throw classifyModelError(error); }
  };
  return {
    model: credentials.model,
    async converse({ instructions, input, images = [], tools, maxSteps, signal, onEvent = () => {}, onUsage = () => {} }) {
      try {
        // The SDK schedules tool calls together; serialize project writes even if the model returns several.
        let pending = Promise.resolve();
        const runner = client.beta.messages.toolRunner({
          model: credentials.model, system: instructions, messages: [userMessage(input, images)],
          max_tokens: 6000, max_iterations: maxSteps, stream: true,
          ...(tools.length ? { tool_choice: { type: 'auto', disable_parallel_tool_use: true } } : {}),
          tools: tools.map(item => betaZodTool({
            name: item.name, description: item.description, inputSchema: item.parameters,
            run: args => {
              const execution = pending.then(() => { signal?.throwIfAborted(); return item.execute(args); });
              pending = execution.catch(() => {});
              return execution;
            },
          })),
        }, { signal });
        let result, steps = 0;
        for await (const stream of runner) {
          steps++;
          for await (const event of stream) {
            if (event.type === 'message_start') onEvent({ type: 'responding' });
            if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') onEvent({ type: 'output', delta: event.delta.text });
          }
          result = await stream.finalMessage();
          const inputTokens = result.usage.input_tokens + (result.usage.cache_creation_input_tokens || 0) + (result.usage.cache_read_input_tokens || 0);
          const outputTokens = result.usage.output_tokens;
          onUsage({ requests: 1, inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, cachedInputTokens: result.usage.cache_read_input_tokens || 0 });
          assertComplete(result);
          signal?.throwIfAborted();
          if (steps >= maxSteps && ['tool_use', 'pause_turn'].includes(result.stop_reason)) throw new AgentModelError('step_limit');
        }
        if (!result || !textOf(result)) throw new AgentModelError('broken_stream');
        return { reply: textOf(result) };
      } catch (error) { throw classifyModelError(error); }
    },
    specialize: structured,
    async summarize({ instructions, input, signal, onUsage }) {
      return (await structured({ instructions, input, schema: summarySchema, signal, onUsage })).summary;
    },
    close: async () => {},
  };
}

module.exports = { createAnthropicModelAdapter };
