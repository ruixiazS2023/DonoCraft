module.exports = output => {
  const result = typeof output === 'string' ? JSON.parse(output) : output;
  const valid = Array.isArray(result?.checks) && result.checks.length > 0;
  return { pass: valid && result.checks.every(c => c.pass === true),
    score: valid ? result.checks.filter(c => c.pass === true).length / result.checks.length : 0,
    reason: valid ? result.checks.filter(c => c.pass !== true).map(c => c.name).join('；') : '缺少真实状态检查' };
};
