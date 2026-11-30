(async () => {
  const sdk = window.donocraftView;
  await sdk.ready;
  let revision, latest, loading = false;
  async function refresh(context) {
    latest = context;
    document.documentElement.dataset.theme = context.theme;
    const english = context.language === 'en';
    document.querySelector('#heading').textContent = english ? 'Characters' : '角色观察';
    document.querySelector('#intro').textContent = english ? 'Voices discovered in your current script.' : '从当前剧本里发现人物与声音。';
    document.querySelector('#selection').textContent = context.selection?.shotId ? `${english ? 'Selected shot' : '当前镜头'} · ${context.selection.shotId}` : '';
    if (!context.visible || loading || revision === `${context.revision}/${context.language}`) return;
    loading = true;
    try {
      const project = await sdk.request('project.read');
      const counts = new Map();
      for (const line of project.script.split('\n')) {
        const match = line.match(/^\s*([^：:\n（）()]{1,16})[：:]/);
        if (match && !['旁白', '画外音'].includes(match[1].trim())) counts.set(match[1].trim(), (counts.get(match[1].trim()) || 0) + 1);
      }
      const cast = document.querySelector('#cast'); cast.replaceChildren();
      for (const [name, count] of counts) {
        const card = document.createElement('article'), title = document.createElement('strong'), meta = document.createElement('span');
        title.textContent = name; meta.textContent = `${count} ${english ? 'dialogue lines' : '句对白'}`;
        card.append(title, meta); cast.append(card);
      }
      if (!counts.size) cast.textContent = english ? 'Write dialogue as “Name: dialogue” to discover characters.' : '在剧本里使用“角色名：对白”，人物会出现在这里。';
      document.querySelector('#footer').textContent = english ? 'Read-only script snapshot · up to 20,000 characters' : '只读剧本快照 · 最多读取 20,000 字';
      revision = `${context.revision}/${context.language}`;
    } finally { loading = false; if (latest !== context) schedule(latest); }
  }
  function schedule(context) { void refresh(context).catch(error => { document.querySelector('#footer').textContent = error.message; }); }
  sdk.subscribe(schedule);
})();
