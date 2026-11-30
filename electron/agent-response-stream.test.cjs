const test = require('node:test'), assert = require('node:assert/strict');
const { completeResponseOutput } = require('./agent-response-stream.cjs');
const tool = (id, args = '{}') => ({ id, type: 'function_call', status: 'completed', name: 'project_overview', call_id: `call-${id}`, arguments: args });
const added = (index, item) => ({ type: 'response.output_item.added', output_index: index, item });
const done = (index, item) => ({ type: 'response.output_item.done', output_index: index, item });
const terminal = (output = [], status = 'completed') => ({ type: `response.${status}`, response: { id:'r',status,output,usage:{total_tokens:5} } });
const collect = async rows => Array.fromAsync(completeResponseOutput((async function*(){yield* rows;})()));
test('only a complete ordered set fills an empty successful terminal output, preserving usage and deltas', async () => {
 const a=tool('a'),b=tool('b'),delta={type:'response.function_call_arguments.delta',delta:'{}'};
 const rows=[added(0,a),added(1,b),done(1,b),delta,done(0,a),terminal()];
 const result=await collect(rows);assert.deepEqual(result.slice(0,-1),rows.slice(0,-1));assert.deepEqual(result.at(-1).response.output,[a,b]);assert.deepEqual(result.at(-1).response.usage,{total_tokens:5});
});
test('populated terminal, incomplete, unmatched, duplicated, non-contiguous and oversized sets stay untouched', async () => {
 const a=tool('a'),b=tool('b');
 const cases=[ [added(0,a),done(0,a),terminal([b])], [added(0,a),done(0,a),terminal([],'incomplete')], [added(0,a),terminal()],
 [added(0,a),done(0,b),terminal()], [added(0,a),added(1,a),done(0,a),done(1,a),terminal()], [added(1,a),done(1,a),terminal()],
 [added(0,a),done(0,{...a,status:'in_progress'}),terminal()], [added(100,a),done(100,a),terminal()],
 [added(0,a),done(0,tool('a','x'.repeat(2*1024*1024))),terminal()] ];
 for(const rows of cases) assert.deepEqual(await collect(rows),rows);
});


test('gateway nested usage metadata is omitted without changing numeric counters or original events', async () => {
 const event = terminal([tool('a')]);
 event.response.usage = { input_tokens: 8, output_tokens: 2, total_tokens: 10,
   input_tokens_details: { cached_tokens: 3, cache_write_tokens_details: { ephemeral_5m_input_tokens: 2 } },
   output_tokens_details: { reasoning_tokens: 1, vendor_metadata: { source: 'gateway' } } };
 const before = structuredClone(event);
 const [result] = await collect([event]);
 assert.deepEqual(result.response.usage, { input_tokens: 8, output_tokens: 2, total_tokens: 10,
   input_tokens_details: { cached_tokens: 3 }, output_tokens_details: { reasoning_tokens: 1 } });
 assert.deepEqual(result.response.output, event.response.output);
 assert.deepEqual(event, before);
});
