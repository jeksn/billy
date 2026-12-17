/**
 * pdf.js is loaded on demand so the main bundle does not carry it; PDFs and
 * missing-cover generation pay the module load only when they need it.
 */
let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | null = null

function loadPdfjs() {
  pdfjsPromise ??= import('pdfjs-dist').then((pdfjsLib) => {
    // Point pdf.js at the worker bundled by Vite. Safe to call repeatedly.
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/build/pdf.worker.min.mjs',
      import.meta.url,
    ).toString()
    return pdfjsLib
  })
  return pdfjsPromise
}

/** Open a PDF that the caller has already read into memory. */
export async function getPdfDocument(data: ArrayBuffer) {
  const pdfjsLib = await loadPdfjs()
  return pdfjsLib.getDocument({ data })
}
