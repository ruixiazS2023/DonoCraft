(async () => {
  const sdk = window.donocraftView;
  const initial = await sdk.ready;
  const input = document.querySelector('#notes'); input.value = initial.state?.text || '';
  let queue = Promise.resolve();
  input.addEventListener('input', () => {
    const text = input.value;
    queue = queue.then(() => sdk.request('view.stage', { text })).catch(error => { document.querySelector('#footer').textContent = error.message; });
  });
  sdk.subscribe(context => {
    input.readOnly = context.readOnly;
    document.documentElement.dataset.theme = context.theme;
    const english = context.language === 'en';
    document.querySelector('#heading').textContent = english ? 'Story notes' : '创作笔记';
    document.querySelector('#intro').textContent = english ? 'A place for the story before it takes shape.' : '把还没成形的故事先留在这里。';
    document.querySelector('#label').textContent = english ? 'Ideas, motivations and scenes' : '灵感、人物动机与场景想法';
    input.placeholder = english ? 'What if this character decided to stay…' : '如果这个角色选择留下来……';
    if (context.reset) input.value = context.state?.text || '';
    document.querySelector('#footer').textContent = english ? 'Separate from the script. Save or keep a recovery draft before closing.' : '笔记独立于项目剧本；关闭前可保存或保留恢复草稿。';
  });
})();
