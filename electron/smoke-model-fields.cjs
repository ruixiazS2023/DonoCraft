// Open only the existing details that contain the field being exercised.
async function revealModelField(modal, selector) {
  const details = modal.locator(selector).locator('xpath=ancestor::details');
  for (let index = 0; index < await details.count(); index++) {
    const item = details.nth(index);
    if (!await item.evaluate(element => element.open)) await item.locator(':scope > summary').click();
  }
}
// Curated configuration editor: selecting a catalog entry does not save it until Add is clicked.
async function selectDefaultModel(modal, kind, model) {
  const section = modal.locator(`section.model-capability:has(#${kind}-model)`);
  const row = section.locator('.model-selected-list > div').filter({ hasText: model });
  if (!await row.count()) {
    await revealModelField(section, `#${kind}-model`);
    await section.locator(`#${kind}-model`).fill(model);
    await section.getByRole('button', { name: '添加', exact: true }).click();
  }
  const makeDefault = row.getByRole('button', { name: '设为默认', exact: true });
  if (await makeDefault.count()) await makeDefault.click();
}
async function selectModelCapabilities(modal, kinds) {
  for (const [kind, label] of Object.entries({ agent: 'Dono', image: '图片生成', video: '视频生成', audio: '音频生成' })) {
    const checkbox = modal.locator('.model-capability-scope label').filter({ hasText: label }).locator('input');
    if (await checkbox.isEnabled()) await checkbox.setChecked(kinds.includes(kind));
    else if (kinds.includes(kind)) throw new Error(`当前服务未开放 ${kind}`);
  }
}
module.exports = { selectDefaultModel, revealModelField, selectModelCapabilities };
