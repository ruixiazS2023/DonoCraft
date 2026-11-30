export const PROJECT_FILE_DRAG_TYPE = 'application/x-donocraft-project-files';

export function startProjectFileDrag(transfer: DataTransfer, sessionId: string, relativePath: string) {
  transfer.clearData();
  transfer.effectAllowed = 'copy';
  transfer.setData(PROJECT_FILE_DRAG_TYPE, JSON.stringify({ sessionId, relativePaths: [relativePath] }));
  transfer.setData('text/plain', relativePath);
}
