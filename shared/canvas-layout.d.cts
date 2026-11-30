type Point = { x: number; y: number };
type Size = { width: number; height: number };
export const defaultSize: Readonly<Size>;
export function findCanvasSlot(nodes: { id: string; position: Point }[], preferred: Point,
  sizes?: Record<string, Partial<Size> | undefined>, size?: Size): Point;
export function canvasSizes(nodes: { id: string }[], input: unknown): Record<string, Size>;
export function arrangeCanvas<T extends { id: string; shotId?: string | null; position: Point; data: { kind: string; referenceVersionId?: string; mediaArtifactId?: string; generationDraft?: { assetTarget?: { entityId: string } | null } } }>(nodes: T[],
  options?: { shotOrder?: string[]; currentShotIds?: string[] | null; nodeIds?: string[] | null; sizes?: Record<string, Size>; entities?: Record<string, { type: string }>; assetTypes?: Record<string, string> }):
  { nodes: T[]; positions: { id: string; x: number; y: number }[]; regions: { key: string; label: string; nodeIds: string[] }[]; shotOrder: string[]; assetCount: number; measuredCount: number };
