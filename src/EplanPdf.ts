import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { pagePoints } from '../shared/eplan-pdf.ts'
import type { DrawingPoint } from '../shared/eplan-table.ts'

// Use a bundled worker. No CDN, embedded actions, PDF links or external font paths.
GlobalWorkerOptions.workerSrc = pdfWorkerUrl
export async function readPdf(bytes: Uint8Array, progress: (msg: string) => void) {
  const loading = getDocument({
    data: bytes,
    stopAtErrors: true,
    useWorkerFetch: false,
    useWasm: false,
    maxImageSize: 4096 * 4096,
  })
  try {
    const doc = await loading.promise
    if (doc.numPages > 160) throw Error('PDF 超过 160 页，请按 PLC 拆分图纸')
    const points: DrawingPoint[] = []
    const skipped: number[] = []
    let texts = 0
    for (let i = 1; i <= doc.numPages; i++) {
      progress('提取 PDF 第 ' + i + ' / ' + doc.numPages + ' 页')
      const page = await doc.getPage(i)
      const viewport = page.getViewport({ scale: 1 })
      const { items } = await page.getTextContent()
      texts += items.length
      if (texts > 400000) throw Error('PDF 文字对象超过 400,000 个，请使用分册或连接点表')
      const lines = items.flatMap((item) => {
        if (!('str' in item) || !item.str.trim()) return []
        const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5])
        return [{ x, y, text: item.str.trim() }]
      })
      const found = pagePoints(i, lines)
      if (!found.length) skipped.push(i)
      points.push(...found)
      if (points.length > 10000) throw Error('图纸超过 10,000 个地址，请按 PLC 拆分')
      page.cleanup()
    }
    if (!points.length)
      throw Error('未在 PDF 文字层找到支持的 I/O 地址。请使用带文字层的图纸或导出 PLC 连接点表。')
    return { doc, points, skipped }
  } catch (e) {
    await loading.destroy()
    throw e
  }
}
