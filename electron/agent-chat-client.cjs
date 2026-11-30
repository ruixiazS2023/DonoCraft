// Agents SDK uses `reasoning`; several Chat-compatible APIs use `reasoning_content`.
// Only translate history after this connection has actually returned the vendor field.
function preserveChatReasoning(client, { reasoningEffort } = {}) {
  const create = client.chat.completions.create.bind(client.chat.completions);
  let vendorReasoning = false;
  async function* stream(source) {
    for await (const chunk of source) {
      yield { ...chunk, choices: chunk.choices?.map(choice => {
        const delta = choice.delta;
        if (typeof delta?.reasoning_content !== 'string') return choice;
        vendorReasoning = true;
        return { ...choice, delta: { ...delta, reasoning: delta.reasoning_content } };
      }) };
    }
  }
  client.chat.completions.create = (body, options) => {
    const messages = vendorReasoning ? body.messages.map(message => {
      if (message.role !== 'assistant' || typeof message.reasoning !== 'string') return message;
      const { reasoning, ...rest } = message;
      return { ...rest, reasoning_content: reasoning };
    }) : body.messages;
    // The SDK strips reasoning_effort for non-GPT models; apply the checked vendor setting at the API boundary.
    const result = create({ ...body, messages, ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}) }, options);
    if (body.stream) {
      const withResponse = result.withResponse.bind(result);
      result.withResponse = async (...args) => {
        const response = await withResponse(...args);
        return { ...response, data: stream(response.data) };
      };
    }
    return result;
  };
  return client;
}
module.exports = { preserveChatReasoning };
