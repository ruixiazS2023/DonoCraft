const { app, dialog } = require('electron');
const path = require('node:path');
const root = process.env.DONOCRAFT_STOP_SMOKE_ROOT;
if (!root) throw Error('Missing isolated root');
app.setPath('userData', path.join(root, 'profile'));
app.setPath('documents', path.join(root, 'Documents'));
dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(root, 'Documents', 'DonoCraftProjects', 'project') });
const { JobQueue } = require('./job-queue.cjs');
const { defineProvider, GenerationProviderError } = require('./generation-provider.cjs');
const provider = defineProvider({ id: 'stop-image-test', displayName: '图片测试', model: 'fixture', kinds: ['image'],
  sourceType: 'generated', executionLocation: 'remote', realGeneration: true, sendsAssets: false, cost: { mode: 'none' },
  run: async () => { throw new GenerationProviderError('service', '图片受理状态未知', { submissionUnknown: true }); } });
require.cache[require.resolve('./job-queue.cjs')].exports.JobQueue = class extends JobQueue {
  constructor(project, options) { super(project, { ...options, providers: [provider],
    defaultProviderIds: { ...options?.defaultProviderIds, image: provider.id } }); }
};
require('./main.cjs');
