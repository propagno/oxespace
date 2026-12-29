/**
 * Which images an answer may show. An image an agent writes into its answer is a request the agent makes on the
 * person's behalf: one that goes to the network tells a server that the answer was read, and can carry text in its
 * address. Inline data and project images can render directly. Local Windows paths must go through the media
 * bridge, which checks allowed roots and handles explicitly selected temporary images.
 */

const INLINE = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/
/** A capture or a small chart; past this an inline image is a dump, shown as a reference. */
export const MAX_INLINE_IMAGE_CHARS = 4_000_000
/** A project image larger than this is not read into the window. */
export { MAX_PROJECT_IMAGE_BYTES } from '../../../shared/types/filesystem'
const VISUAL_FILE = /\.(?:png|jpe?g|gif|webp|mp4|webm|mov|mkv|m4v)$/i
const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp)$/i

/** Windows drive paths would otherwise be stripped as unknown URL schemes. */
export function windowsFileLink(raw?: string): string | null {
  if (!raw || raw.length > 4096 || !/^[a-z]:(?:[\\/]|%5c)/i.test(raw)) return null
  try {
    const path = decodeURIComponent(raw).replace(/\\/g, '/')
    const file = path.replace(/:[1-9]\d{0,8}(?::[1-9]\d{0,8})?$/, '')
    if (!/\.[a-z0-9]{1,16}$/i.test(file) || /[:?#<>"|*]|\p{Cc}/u.test(file.slice(2)) ||
        file.slice(3).split('/').some(part => !part || /[. ]$/.test(part))) return null
    return path
  } catch { return null }
}

export function windowsVisualPath(raw?: string): string | null {
  const file = windowsFileLink(raw)
  return file && VISUAL_FILE.test(file) ? file : null
}

/** The `data:` address as written, when it is a raster image of a size worth drawing; null otherwise. */
export function inlineImageSource(src: string | undefined): string | null {
  if (!src || src.length > MAX_INLINE_IMAGE_CHARS) return null
  return INLINE.test(src) ? src : null
}

/**
 * An image file inside the project, as a path relative to its root; null for an address with a scheme, a path that
 * leaves the project, or a file that is not a raster image.
 */
export function projectImagePath(src: string | undefined, rootPath: string, includeVideo = false): string | null {
  if (!src || src.length > 1024 || !rootPath) return null
  let value = src.trim().replace(/[?#].*$/, '')
  try { value = decodeURIComponent(value) } catch { /* as written */ }
  value = value.replace(/\\/g, '/')
  const root = rootPath.replace(/\\/g, '/').replace(/\/+$/, '')
  const drive = /^[A-Za-z]:\//
  if (drive.test(value) || value.startsWith('/')) {
    const insensitive = drive.test(root)
    const head = value.slice(0, root.length)
    if (value.length <= root.length || value[root.length] !== '/' || (insensitive ? head.toLowerCase() !== root.toLowerCase() : head !== root)) return null
    value = value.slice(root.length + 1)
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return null
  value = value.replace(/^(\.\/)+/, '')
  if (!value || !(includeVideo ? VISUAL_FILE : IMAGE_FILE).test(value) || /[\u0000-\u001f]/.test(value) || value.split('/').some(part => part === '' || part === '.' || part === '..')) return null
  return value
}
