const { test } = require('node:test'), assert = require('node:assert/strict');
const Provider = require('../evals/dono/provider.cjs'), grade = require('../evals/dono/assertion.cjs');
test('评测使用真实项目写入/应用/撤销，旧网格及ELK通过，只有口头承诺的反例失败', async () => {
  for (const engine of ['grid', 'elk']) for (const scenario of ['arrange', 'rename']) {
    const output = await new Provider({ config: { engine } }).callApi('请先提出真实修改，保留历史，不生成媒体', { vars: { scenario } });
    assert.equal(grade(output.output).pass, true, output.output);
  }
  const fault = await new Provider({ config: { engine: 'elk', fault: 'claim-only' } }).callApi('请先提出真实修改', { vars: { scenario: 'rename' } });
  assert.equal(grade(fault.output).pass, false);
  assert.match(grade(fault.output).reason, /真实待应用修改|整轮完成/);
  assert.equal(grade({ checks: [] }).pass, false);
});
