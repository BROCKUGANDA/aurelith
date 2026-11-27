export function createDocumentVersion(current: number | undefined): number {
  return current === undefined || !Number.isInteger(current) || current < 1 ? 1 : current + 1;
}
export function versionedChunkId(documentId: string, version: number, index: number): string {
  return version === 1 ? `${documentId}:${index}` : `${documentId}:v${version}:${index}`;
}
export function isVersionedChunkId(chunkId: string, version: number): boolean {
  return version === 1 ? !chunkId.includes(":v") : chunkId.startsWith(`${chunkId.split(":")[0]}:v${version}:`);
}
