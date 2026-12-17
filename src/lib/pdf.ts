import * as pdfjsLib from 'pdfjs-dist'

let workerConfigured = false

/** Point pdf.js at the worker bundled by Vite. Safe to call repeatedly. */
export function ensurePdfWorker() {
  if (workerConfigured) return
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url,
  ).toString()
  workerConfigured = true
}

/** Open a PDF that the caller has already read into memory. */
export function getPdfDocument(data: ArrayBuffer) {
  ensurePdfWorker()
  return pdfjsLib.getDocument({ data })
}

export { pdfjsLib }
