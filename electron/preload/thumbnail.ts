import { ipcRenderer } from 'electron'

ipcRenderer.on('thumbnail', async (event, { bytes, width, type }) => {
  const port = event.ports[0]
  let bitmap: ImageBitmap | undefined
  try {
    bitmap = await createImageBitmap(new Blob([bytes]))
    if (bitmap.width <= width) return port.postMessage(null)
    const height = Math.max(1, Math.round(bitmap.height * width / bitmap.width))
    if (height > 8192) return port.postMessage(null)
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')
    if (!context) return port.postMessage(null)
    context.drawImage(bitmap, 0, 0, width, height)
    const blob = await canvas.convertToBlob({ type, quality: 0.82 })
    port.postMessage(new Uint8Array(await blob.arrayBuffer()))
  } catch { port.postMessage(null) }
  finally { bitmap?.close(); port.close() }
})
