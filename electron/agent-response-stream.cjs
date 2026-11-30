// The Agents SDK accepts numeric token detail counters only. Some gateways add
// nested cache metadata; omit those extensions without changing the billed totals.
function numericUsageDetails(response) {
  if (!response?.usage) return response;
  const usage = { ...response.usage };
  for (const field of ['input_tokens_details', 'output_tokens_details']) {
    const details = usage[field];
    if (details && typeof details === 'object' && !Array.isArray(details)) {
      usage[field] = Object.fromEntries(Object.entries(details).filter(([, value]) => typeof value === 'number'));
    }
  }
  return { ...response, usage };
}

// Some Responses gateways send completed output items but omit the terminal
// output array. Repair only a complete, ordered set; never run partial deltas.
async function* completeResponseOutput(stream) {
  const added = new Map(), done = new Map();
  let bytes = 0, bounded = true;
  for await (const original of stream) {
    const event = original.response ? { ...original, response: numericUsageDetails(original.response) } : original;
    const index = event.output_index, item = event.item;
    if (Number.isSafeInteger(index) && index >= 0 && item?.id && ['response.output_item.added', 'response.output_item.done'].includes(event.type)) {
      bytes += Buffer.byteLength(JSON.stringify(item));
      if (index >= 100 || bytes > 2 * 1024 * 1024) bounded = false;
      if (bounded) (event.type.endsWith('.added') ? added : done).set(index, item);
    }
    if (event.type === 'response.completed' && event.response?.status === 'completed' && Array.isArray(event.response.output) && !event.response.output.length && bounded && added.size && added.size === done.size) {
      const ordered = [...done].sort(([a], [b]) => a - b);
      const complete = ordered.every(([index, item], position) => index === position && added.get(index)?.id === item.id && (!item.status || item.status === 'completed'));
      if (complete && new Set(ordered.map(([, item]) => item.id)).size === ordered.length) {
        yield { ...event, response: { ...event.response, output: ordered.map(([, item]) => item) } };
        continue;
      }
    }
    yield event;
  }
}

function repairResponseStreams(client) {
  const create = client.responses.create.bind(client.responses);
  client.responses.create = (...args) => {
    const result = create(...args);
    if (!args[0]?.stream) return result.then(numericUsageDetails);
    if (args[0]?.stream && typeof result.withResponse === 'function') {
      const withResponse = result.withResponse.bind(result);
      result.withResponse = async (...options) => {
        const response = await withResponse(...options);
        return { ...response, data: completeResponseOutput(response.data) };
      };
    }
    return result;
  };
  return client;
}
module.exports = { completeResponseOutput, repairResponseStreams };
