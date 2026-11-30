const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { z } = require('zod');
const { createAgentModelAdapter, AgentModelError } = require('./agent-model.cjs');
const { schemas } = require('./agent-specialists.cjs');
const { createAgentTools } = require('./agent-tools.cjs');
const { AGENT_PROVIDERS } = require('../shared/agent-providers.cjs');

const proposal = { summary: '补齐场景', issues: [], edits: [{ find: '', replace: '雨夜站台。' }] };
const image = 'data:image/png;base64,aW1hZ2U=';

async function api(t, providerId, respond, model = AGENT_PROVIDERS[providerId].models[0]) {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const value = { url: request.url, headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString()) };
    requests.push(value);
    await respond(value.body, response, requests.length);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const adapter = createAgentModelAdapter({ providerId, apiKey: 'local-test-secret',
    model, baseUrl: `http://127.0.0.1:${server.address().port}/v1` });
  t.after(async () => { await adapter.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return { adapter, requests };
}

function chatStream(response, { text, calls, reasoning, finish = calls ? 'tool_calls' : 'stop', reportUsage = true }) {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (delta, finishReason = null) => response.write(`data: ${JSON.stringify({
    id: 'chat-local', object: 'chat.completion.chunk', created: 0, model: 'local-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`);
  send({ role: 'assistant' });
  if (reasoning) { send({ reasoning_content: reasoning.slice(0, 2) }); send({ reasoning_content: reasoning.slice(2) }); }
  if (calls) calls.forEach((call, index) => {
    send({ tool_calls: [{ index, id: `call-${index}`, type: 'function', function: { name: call.name, arguments: '' } }] });
    send({ tool_calls: [{ index, function: { arguments: JSON.stringify(call.args) } }] });
  });
  if (text) { send({ content: text.slice(0, 2) }); send({ content: text.slice(2) }); }
  send({}, finish);
  if (reportUsage) response.write(`data: ${JSON.stringify({ id: 'chat-local', object: 'chat.completion.chunk', created: 0, model: 'local-model', choices: [], usage: { prompt_tokens: 10, completion_tokens: 12, total_tokens: 22 } })}\n\n`);
  response.end('data: [DONE]\n\n');
}

function messageStream(response, { text, calls, stop = calls ? 'tool_use' : 'end_turn' }) {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = event => response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  send({ type: 'message_start', message: { id: 'msg-local', type: 'message', role: 'assistant', content: [],
    model: 'local-model', stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } });
  if (calls) calls.forEach((call, index) => {
    send({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: `call-${index}`, name: call.name, input: {} } });
    send({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.args) } });
    send({ type: 'content_block_stop', index });
  });
  if (text) {
    const index = calls?.length || 0;
    send({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
    send({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
    send({ type: 'content_block_stop', index });
  }
  send({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 10 } });
  send({ type: 'message_stop' });
  response.end();
}

function structuredReply(response, content, anthropic) {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(anthropic
    ? { id: 'msg-json', type: 'message', role: 'assistant', model: 'local-model', stop_reason: 'end_turn', stop_sequence: null,
      content: [{ type: 'text', text: JSON.stringify(content) }],
      usage: { input_tokens: 10, output_tokens: 12, cache_read_input_tokens: 3, cache_creation_input_tokens: 2 } }
    : { id: 'chat-json', object: 'chat.completion', created: 0, model: 'local-model',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(content) } }],
      usage: { prompt_tokens: 10, completion_tokens: 12, total_tokens: 22 } }));
}

for (const providerId of ['deepseek', 'aliyun', 'zhipu', 'kimi', 'anthropic', 'volcengine-ark', 'minimax']) {
  const anthropic = providerId === 'anthropic';
  test(`${providerId}: streams replies, validates tools and sends tool results back through the real SDK`, async t => {
    const stream = anthropic ? messageStream : chatStream;
    const { adapter, requests } = await api(t, providerId, (_body, response, count) =>
      stream(response, count === 1 ? { calls: [{ name: 'read_project', args: { title: '雨夜' } }] } : { text: '已读取项目。' }));
    const executed = [];
    const events = [];
    const usages = [];
    const output = await adapter.converse({ instructions: '查看项目', input: '读取雨夜', images: [image],
      tools: [{ name: 'read_project', description: '读取项目', parameters: z.object({ title: z.string() }),
        execute: args => { executed.push(args); return '项目内容'; } }],
      maxSteps: 3, onEvent: event => events.push(event), onUsage: value => usages.push(value) });
    assert.equal(output.reply, '已读取项目。');
    assert.deepEqual(executed, [{ title: '雨夜' }]);
    assert.equal(requests.length, 2);
    assert.equal(usages.reduce((sum, value) => sum + value.requests, 0), 2);
    assert.ok(usages.reduce((sum, value) => sum + value.totalTokens, 0) > 0);
    assert.ok(events.some(event => event.type === 'responding'));
    assert.equal(events.filter(event => event.type === 'output').map(event => event.delta).join(''), output.reply);
    if (anthropic) {
      assert.equal(new URL(requests[0].url, 'http://localhost').pathname, '/v1/messages');
      assert.equal(requests[0].headers['x-api-key'], 'local-test-secret');
      assert.equal(requests[0].headers['anthropic-version'], '2023-06-01');
      assert.equal(requests[0].headers.authorization, undefined);
      assert.equal(requests[0].body.messages[0].content[1].source.media_type, 'image/png');
      assert.equal(requests[0].body.tool_choice.disable_parallel_tool_use, true);
      assert.deepEqual(requests[1].body.messages.at(-1).content[0], { type: 'tool_result', tool_use_id: 'call-0', content: '项目内容' });
    } else {
      assert.equal(requests[0].url, '/v1/chat/completions');
      assert.equal(requests[0].headers.authorization, 'Bearer local-test-secret');
      if (providerId === 'aliyun') assert.equal(requests[0].body.enable_thinking, false);
      else if (providerId === 'minimax') { assert.equal(requests[0].body.thinking, undefined); assert.equal(requests[0].body.reasoning_split, true); }
      else assert.deepEqual(requests[0].body.thinking, { type: providerId === 'zhipu' ? 'enabled' : 'disabled' });
      assert.equal(requests[0].body.parallel_tool_calls, false);
      assert.equal(requests[0].body.tools[0].function.strict, false);
      assert.equal(requests[0].body.messages[1].content[1].image_url.url, image);
      assert.equal(requests[1].body.messages.at(-1).role, 'tool');
      assert.equal(requests[1].body.messages.at(-1).content, '项目内容');
    }
  });

  test(`${providerId}: structured specialists and summaries validate outputs and account for usage`, async t => {
    const { adapter, requests } = await api(t, providerId, (_body, response, count) =>
      structuredReply(response, count === 1 ? proposal : { summary: '已整理雨夜站台。' }, anthropic));
    let usage;
    assert.deepEqual(await adapter.specialize({ name: '编剧', instructions: '整理剧本', input: '雨夜站台',
      images: [image], schema: schemas.screenwriter, onUsage: value => { usage = value; } }), proposal);
    assert.deepEqual(usage, anthropic ? { requests: 1, inputTokens: 15, outputTokens: 12, totalTokens: 27, cachedInputTokens: 3 }
      : { requests: 1, inputTokens: 10, outputTokens: 12, totalTokens: 22, cachedInputTokens: 0 });
    assert.equal(await adapter.summarize({ instructions: '摘要', input: '雨夜站台' }), '已整理雨夜站台。');
    assert.equal(requests[0].body.tools?.length || 0, 0);
    if (anthropic) assert.equal(requests[0].body.output_config.format.type, 'json_schema');
    else {
      assert.deepEqual(requests[0].body.response_format, { type: 'json_object' });
      assert.match(requests[0].body.messages[0].content, /JSON Schema/);
      assert.equal(requests[0].body.max_tokens, 6000);
    }
  });

  test(`${providerId}: rejects invalid tool arguments, respects the step limit and stops on cancellation`, async t => {
    const stream = anthropic ? messageStream : chatStream;
    let executions = 0;
    let validArguments = false;
    const { adapter } = await api(t, providerId, (_body, response) =>
      stream(response, { calls: [{ name: 'edit_project', args: { count: validArguments ? 1 : 'bad' } }] }));
    const tools = [{ name: 'edit_project', description: '编辑项目', parameters: z.object({ count: z.number() }),
      execute: () => { executions++; return 'ok'; } }];
    await assert.rejects(adapter.converse({ instructions: '编辑', input: '修改', tools, maxSteps: 2 }),
      error => error instanceof AgentModelError && error.kind === 'step_limit');
    assert.equal(executions, 0);
    validArguments = true;
    const controller = new AbortController();
    await assert.rejects(adapter.converse({ instructions: '编辑', input: '修改', tools, maxSteps: 3, signal: controller.signal,
      onEvent: () => controller.abort() }), AgentModelError);
    assert.equal(executions, 0);
  });

  test(`${providerId}: the full production tool catalog can be sent through the adapter`, async t => {
    const { adapter, requests } = await api(t, providerId, (_body, response) =>
      (anthropic ? messageStream : chatStream)(response, { text: '可以开始制作。' }));
    const tools = createAgentTools({});
    await adapter.converse({ instructions: '回复', input: '你好', tools, maxSteps: 1 });
    assert.deepEqual(requests[0].body.tools.map(tool => anthropic ? tool.name : tool.function.name), tools.map(tool => tool.name));
  });

  test(`${providerId}: errors expose only sanitized metadata and structured output fails closed`, async t => {
    const { adapter } = await api(t, providerId, (_body, response, count) => {
      if (count === 1) {
        response.writeHead(401, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'local-test-secret https://private-gateway.invalid' } }));
      } else structuredReply(response, { summary: 'incomplete proposal' }, anthropic);
    });
    await assert.rejects(adapter.converse({ instructions: '回复', input: '你好', tools: [], maxSteps: 1 }), error => {
      assert.equal(error.kind, 'refused');
      assert.equal(error.status, 401);
      assert.doesNotMatch(JSON.stringify(error.cause) + error.message, /local-test-secret|private-gateway/);
      return true;
    });
    await assert.rejects(adapter.specialize({ name: '编剧', instructions: '整理', input: '雨夜', schema: schemas.screenwriter }),
      error => error instanceof AgentModelError && error.kind === 'broken_stream');
  });
}

test('Claude serializes simultaneous tool calls and rejects a truncated stream before executing tools', async t => {
  const { adapter } = await api(t, 'anthropic', (_body, response, count) =>
    messageStream(response, count === 1 ? { calls: [
      { name: 'write_project', args: { index: 1 } }, { name: 'write_project', args: { index: 2 } },
    ] } : count === 2 ? { text: '已更新。' } : { calls: [{ name: 'write_project', args: { index: 3 } }], stop: 'max_tokens' }));
  const order = [];
  const tools = [{ name: 'write_project', description: '更新', parameters: z.object({ index: z.number() }), execute: async args => {
    order.push(`start-${args.index}`);
    await new Promise(resolve => setTimeout(resolve, 10));
    order.push(`end-${args.index}`);
    return 'ok';
  } }];
  await adapter.converse({ instructions: '更新', input: '更新两次', tools, maxSteps: 3 });
  assert.deepEqual(order, ['start-1', 'end-1', 'start-2', 'end-2']);
  await assert.rejects(adapter.converse({ instructions: '更新', input: '更新', tools, maxSteps: 3 }),
    error => error instanceof AgentModelError && error.code === 'output_limit');
  assert.equal(order.length, 4);
});

for (const providerId of ['zhipu', 'aliyun']) test(`${providerId}: forced-thinking GLM preserves reasoning through tool calls without exposing it`, async t => {
  const { adapter, requests } = await api(t, providerId, (_body, response, count) =>
    chatStream(response, count === 1 ? { reasoning: 'private-reasoning', calls: [{ name: 'read_project', args: {} }] } : { text: '已读取' }), 'glm-5.3');
  const events = []; let executions = 0;
  const result = await adapter.converse({ instructions: '读取项目', input: 'test', maxSteps: 3,
    tools: [{ name: 'read_project', description: '读取项目', parameters: z.object({}), execute: () => { executions++; return '项目'; } }],
    onEvent: event => events.push(event) });
  assert.equal(result.reply, '已读取'); assert.equal(executions, 1);
  const body = requests[0].body;
  if (providerId === 'zhipu') assert.deepEqual(body.thinking, { type: 'enabled' });
  else assert.equal(body.enable_thinking, true);
  assert.equal(body.reasoning_effort, 'low', JSON.stringify({ model: body.model, thinking: body.thinking, enable_thinking: body.enable_thinking, reasoning_effort: body.reasoning_effort, keys: Object.keys(body) }));
  const assistant = requests[1].body.messages.find(message => message.tool_calls?.length);
  assert.equal(assistant.reasoning_content, 'private-reasoning');
  assert.equal(assistant.reasoning, undefined);
  assert.doesNotMatch(JSON.stringify(events), /private-reasoning/);
});

for (const providerId of ['deepseek', 'anthropic']) test(`${providerId} 使用实际 SDK 完成无工具的逐项结构化核验并统计用量`, async t => {
  const { checkCompletion } = require('./agent-completion.cjs');
  const report = { replyConsistent: true, requirements: [{ requirement: '修改第一镜', kind: 'operation', status: 'pending', evidence: ['actual-call'], detail: '实际提案仍需应用' }] };
  const { adapter, requests } = await api(t, providerId, (_body, response) => structuredReply(response, report, providerId === 'anthropic'));
  const usages = [];
  const checked = await checkCompletion({ adapter, turn: { message: '修改第一镜，不生成', mode: 'ask', steering: [] },
    state: { reply: '已改好', changes: [], pending: [{ tool: 'shot_update' }], receipts: [{ callId: 'actual-call', tool: 'shot_update', effect: 'write',
      args: { shot: 'S01', title: '新标题' }, result: { status: 'completed', data: { pending: true } } }] },
    signal: new AbortController().signal, onUsage: usage => usages.push(usage) });
  assert.deepEqual(checked, report);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.tools, undefined);
  assert.equal(usages.length, 1);
  assert.ok(usages[0].totalTokens > 0);
});

test('MiniMax splits reasoning for tool continuity and structured output without rendering thinking as the answer', async t => {
  const { adapter, requests } = await api(t, 'minimax', (body, response, count) => {
    assert.equal(body.reasoning_split, true);
    if (!body.stream) { response.setHeader('content-type', 'application/json'); return response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', reasoning_content: 'private-reasoning', content: JSON.stringify(proposal) } }], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } })); }
    chatStream(response, count === 1 ? { reasoning: 'private-reasoning', calls: [{ name: 'read_project', args: {} }] } : { text: '已读取项目' });
  });
  const events = [];
  const result = await adapter.converse({ instructions: '读取项目', input: '读取', maxSteps: 3, onEvent: e => events.push(e), tools: [{ name: 'read_project', description: '读取项目', parameters: z.object({}), execute: () => '项目' }] });
  assert.equal(result.reply, '已读取项目');
  assert.equal(requests[1].body.messages.find(m => m.tool_calls)?.reasoning_content, 'private-reasoning');
  assert.doesNotMatch(JSON.stringify(events), /private-reasoning/);
  const output = await adapter.specialize({ name: '编剧', instructions: '修改', input: '场景', schema: schemas.screenwriter });
  assert.deepEqual(output, proposal);
});
