export const MEDIA_SCHEME = 'oxe-media'

export function buildMediaUrl(fullPath: string, width?: number): string {
  const base = `${MEDIA_SCHEME}://local/?path=${encodeURIComponent(fullPath)}`
  return width && Number.isFinite(width) ? `${base}&w=${Math.round(width)}` : base
}
