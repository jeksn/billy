import {
  ArrowLeftIcon,
  BookmarkIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MinusIcon,
  PlusIcon,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist'

import { Button } from '@/components/ui/button'
import { cn } from 'cn'
import { BookmarksPanel } from '@/components/reader-bookmarks'
import {
  PageNumberModeButton,
  PageNumberOverlay,
} from '@/components/reader-page-numbers'
import { useBookmarks } from '@/hooks/use-bookmarks'
import { usePageNumberMode } from '@/hooks/use-page-number-mode'
import { usePersistentState } from '@/hooks/use-persistent-state'
import { readBookFile, type Book } from '@/lib/api'
import { getPdfDocument } from '@/lib/pdf'
import { saveProgress } from '@/lib/progress'

const IS_MAC = /Mac/i.test(navigator.userAgent)
const HEADER_HEIGHT = 56
/** Leave the page top just under the floating header when restoring/jumping. */
const HEADER_OFFSET = HEADER_HEIGHT + 8
const MAX_PAGE_WIDTH = 1000
const MIN_ZOOM = 0.5
const MAX_ZOOM = 3

type ReaderStatus = 'loading' | 'ready' | 'error'

/** Saved PDF positions look like `page:12` in the progress `cfi` column. */
function pageFromCfi(cfi: string | null): number | null {
  const match = /^page:(\d+)$/.exec(cfi ?? '')
  return match ? Number(match[1]) : null
}

/**
 * The pre-per-book global zoom, read once so an existing preference seeds
 * each book's first open instead of resetting to 100%.
 */
function legacyGlobalZoom(): number {
  try {
    const value = Number(
      JSON.parse(localStorage.getItem('billy.reader.pdfZoom') ?? 'null'),
    )
    return Number.isFinite(value) && value > 0 ? value : 1
  } catch {
    return 1
  }
}

/**
 * One canvas per page, rendered only while it is near the viewport. Pages that
 * scroll far away drop their canvas again so a 600-page PDF does not pin
 * hundreds of megabytes of bitmap in the webview.
 */
function PdfPage({
  doc,
  pageNumber,
  width,
  aspect,
}: {
  doc: PDFDocumentProxy
  pageNumber: number
  width: number
  /** Height/width of page 1, used to reserve space before this page renders. */
  aspect: number
}) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [visible, setVisible] = useState(false)
  const [rendered, setRendered] = useState(false)
  const [pageAspect, setPageAspect] = useState(aspect)
  const height = Math.round(width * pageAspect)

  useEffect(() => {
    const wrapper = wrapperRef.current
    if (!wrapper) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        setVisible(entry.isIntersecting)
        if (entry.isIntersecting) return
        // Release the bitmap once the page is well out of view.
        const canvas = canvasRef.current
        if (canvas) {
          canvas.width = 0
          canvas.height = 0
        }
        setRendered(false)
      },
      // Render ahead of the viewport so scrolling does not show blank paper.
      { rootMargin: '800px 0px' },
    )
    observer.observe(wrapper)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!visible || width <= 0) return
    let cancelled = false
    let task: RenderTask | null = null

    const render = async () => {
      const page: PDFPageProxy = await doc.getPage(pageNumber)
      if (cancelled) return
      const base = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: width / base.width })
      const canvas = canvasRef.current
      if (!canvas || cancelled) return

      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.floor(viewport.width * ratio)
      canvas.height = Math.floor(viewport.height * ratio)
      canvas.style.width = `${Math.floor(viewport.width)}px`
      canvas.style.height = `${Math.floor(viewport.height)}px`
      setPageAspect(viewport.height / viewport.width)

      task = page.render({
        canvas,
        viewport,
        transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
      })
      await task.promise
      if (!cancelled) setRendered(true)
    }

    render().catch((error: unknown) => {
      if (error instanceof Error && error.name === 'RenderingCancelledException') {
        return
      }
      console.error(`PDF page ${pageNumber} failed to render`, error)
    })

    return () => {
      cancelled = true
      task?.cancel()
    }
  }, [visible, width, doc, pageNumber])

  return (
    <div
      ref={wrapperRef}
      data-page={pageNumber}
      className="relative mx-auto shrink-0"
      style={{ width, height: rendered ? undefined : height }}
    >
      <canvas
        ref={canvasRef}
        className={cn(
          'block bg-white shadow-[0_2px_18px_rgba(0,0,0,0.22)]',
          !rendered && 'opacity-0',
        )}
      />
    </div>
  )
}

export function PdfReaderView({
  book,
  resumeCfi,
  onClose,
}: {
  book: Book
  /** Saved location to restore, if the book has been started. */
  resumeCfi: string | null
  onClose: () => void
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const restoredRef = useRef(false)
  const scrollFrameRef = useRef<number | null>(null)
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [numPages, setNumPages] = useState(0)
  const [aspect, setAspect] = useState(1.4)
  const [pageWidth, setPageWidth] = useState(0)
  const [status, setStatus] = useState<ReaderStatus>('loading')
  const [currentPage, setCurrentPage] = useState(
    () => pageFromCfi(resumeCfi) ?? 1,
  )
  const [bookmarksOpen, setBookmarksOpen] = useState(false)
  const { bookmarks, add: addBookmark, remove: removeBookmark } = useBookmarks(
    book.id,
  )
  // Zoom is remembered per book, seeded from the old global key on first open.
  const [zoom, setZoom] = usePersistentState<number>(
    `billy.reader.pdfZoom.${book.id}`,
    legacyGlobalZoom(),
  )
  const [pageNumberMode, setPageNumberMode] = usePageNumberMode()
  const initialPage = pageFromCfi(resumeCfi)

  useEffect(() => {
    let cancelled = false
    let task: PDFDocumentLoadingTask | null = null

    const load = async () => {
      try {
        const file = await readBookFile(book.path)
        if (cancelled) return
        task = await getPdfDocument(await file.arrayBuffer())
        if (cancelled) {
          // The effect cleanup ran while pdf.js was loading, before `task`
          // was assigned, so nothing else will destroy this loading task.
          void task.destroy()
          return
        }
        const loaded = await task.promise
        if (cancelled) return
        const first = await loaded.getPage(1)
        const viewport = first.getViewport({ scale: 1 })
        if (cancelled) return
        setAspect(viewport.height / viewport.width)
        setNumPages(loaded.numPages)
        setDoc(loaded)
        setStatus('ready')
      } catch (error) {
        if (cancelled) return
        setStatus('error')
        toast.error(`Failed to open PDF: ${String(error)}`)
      }
    }
    void load()

    return () => {
      cancelled = true
      void task?.destroy()
    }
  }, [book.path])

  // Fit the page to the window; zoom multiplies that base width.
  useEffect(() => {
    const scroll = scrollRef.current
    if (!scroll) return
    const update = () => {
      const available = scroll.clientWidth - 48
      setPageWidth(Math.max(240, Math.min(available, MAX_PAGE_WIDTH)))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(scroll)
    return () => observer.disconnect()
  }, [status])

  const scrollToPage = useCallback((page: number, smooth = false) => {
    const scroll = scrollRef.current
    if (!scroll) return
    const target = scroll.querySelector<HTMLElement>(`[data-page="${page}"]`)
    if (!target) return
    const top =
      target.getBoundingClientRect().top -
      scroll.getBoundingClientRect().top +
      scroll.scrollTop
    scroll.scrollTo({
      top: Math.max(0, top - HEADER_OFFSET),
      behavior: smooth ? 'smooth' : 'auto',
    })
  }, [])

  // Restore the saved page once the first batch of pages has layout.
  useEffect(() => {
    if (status !== 'ready' || restoredRef.current) return
    restoredRef.current = true
    if (initialPage && initialPage > 1) {
      requestAnimationFrame(() => scrollToPage(initialPage))
    }
  }, [status, initialPage, scrollToPage])

  const updateCurrentPage = useCallback(() => {
    if (scrollFrameRef.current !== null) return
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null
      const scroll = scrollRef.current
      if (!scroll) return
      const rect = scroll.getBoundingClientRect()
      const center = rect.top + rect.height / 2
      let closest = 1
      let closestDistance = Infinity
      for (const page of scroll.querySelectorAll<HTMLElement>('[data-page]')) {
        const bounds = page.getBoundingClientRect()
        // Pages are in reading order, so once one starts below the viewport
        // centre the later ones cannot be closer.
        if (bounds.top > center && closestDistance < Infinity) break
        const distance = Math.abs((bounds.top + bounds.bottom) / 2 - center)
        if (distance < closestDistance) {
          closestDistance = distance
          closest = Number(page.dataset.page)
        }
      }
      setCurrentPage(closest)
    })
  }, [])

  useEffect(
    () => () => {
      if (scrollFrameRef.current !== null) {
        cancelAnimationFrame(scrollFrameRef.current)
      }
    },
    [],
  )

  // Save the page as the reading position. Percentage drives the
  // unread/in-progress/completed status on cards and in the library. The
  // timeout keeps a fast scrollbar drag from writing once per page. Progress
  // is flushed when the reader closes.
  const latestProgress = useRef({ page: currentPage, numPages, ready: false })
  useEffect(() => {
    latestProgress.current = {
      page: currentPage,
      numPages,
      ready: status === 'ready' && pageWidth > 0,
    }
  }, [currentPage, numPages, pageWidth, status])

  useEffect(() => {
    if (status !== 'ready' || numPages === 0 || pageWidth === 0) return
    const timer = window.setTimeout(() => {
      const percent = Math.min(100, (currentPage / numPages) * 100)
      void saveProgress(
        book.id,
        `page:${currentPage}`,
        percent,
        Date.now(),
      )
    }, 400)
    return () => window.clearTimeout(timer)
  }, [book.id, currentPage, numPages, pageWidth, status])

  useEffect(
    () => () => {
      const { page, numPages: total, ready } = latestProgress.current
      if (!ready || total === 0) return
      void saveProgress(
        book.id,
        `page:${page}`,
        Math.min(100, (page / total) * 100),
        Date.now(),
      )
    },
    [book.id],
  )

  const goToPage = useCallback(
    (page: number) => {
      const target = Math.min(Math.max(1, page), numPages)
      setCurrentPage(target)
      scrollToPage(target, true)
    },
    [numPages, scrollToPage],
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // Escape closes an open panel before it closes the reader.
        if (bookmarksOpen) {
          setBookmarksOpen(false)
        } else {
          onClose()
        }
      } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
        event.preventDefault()
        goToPage(currentPage + 1)
      } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault()
        goToPage(currentPage - 1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [currentPage, goToPage, onClose, bookmarksOpen])

  const adjustZoom = (delta: number) => {
    setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom + delta)))
  }

  const displayedWidth = Math.round(pageWidth * zoom)

  return (
    <div className="reader-surface fixed inset-0 z-50 bg-muted">
      <div
        ref={scrollRef}
        onScroll={updateCurrentPage}
        className="absolute inset-0 overflow-auto px-6 pt-16 pb-10"
      >
        {status === 'ready' && doc && pageWidth > 0 && (
          <div className="flex flex-col gap-4">
            {Array.from({ length: numPages }, (_, index) => (
              <PdfPage
                key={index + 1}
                doc={doc}
                pageNumber={index + 1}
                width={displayedWidth}
                aspect={aspect}
              />
            ))}
          </div>
        )}
      </div>

      <header
        className={cn(
          'absolute inset-x-0 top-0 z-20 flex items-center gap-2 px-4 py-2',
          'bg-background/80 backdrop-blur',
          IS_MAC && 'pl-20',
        )}
      >
        <Button variant="ghost" size="icon-sm" onClick={onClose}>
          <ArrowLeftIcon />
          <span className="sr-only">Back to library</span>
        </Button>
        <span className="truncate text-sm font-medium" title={book.title}>
          {book.title}
        </span>

        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={status !== 'ready' || currentPage <= 1}
            onClick={() => goToPage(currentPage - 1)}
          >
            <ChevronLeftIcon />
            <span className="sr-only">Previous page</span>
          </Button>
          <span className="min-w-20 text-center text-xs text-muted-foreground tabular-nums">
            {numPages > 0 ? `${currentPage} / ${numPages}` : '—'}
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={status !== 'ready' || currentPage >= numPages}
            onClick={() => goToPage(currentPage + 1)}
          >
            <ChevronRightIcon />
            <span className="sr-only">Next page</span>
          </Button>

          <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />

          <Button
            variant="ghost"
            size="icon-sm"
            disabled={zoom <= MIN_ZOOM}
            onClick={() => adjustZoom(-0.1)}
          >
            <MinusIcon />
            <span className="sr-only">Zoom out</span>
          </Button>
          <span className="min-w-12 text-center text-xs text-muted-foreground tabular-nums">
            {Math.round(zoom * 100)}%
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={zoom >= MAX_ZOOM}
            onClick={() => adjustZoom(0.1)}
          >
            <PlusIcon />
            <span className="sr-only">Zoom in</span>
          </Button>

          <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />

          <PageNumberModeButton
            mode={pageNumberMode}
            onChange={setPageNumberMode}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setBookmarksOpen((open) => !open)}
          >
            <BookmarkIcon
              className={
                bookmarks.some((b) => b.cfi === `page:${currentPage}`)
                  ? 'fill-current'
                  : undefined
              }
            />
            <span className="sr-only">Toggle bookmarks</span>
          </Button>
        </div>
      </header>

      {bookmarksOpen && (
        <BookmarksPanel
          bookmarks={bookmarks}
          currentCfi={status === 'ready' ? `page:${currentPage}` : null}
          addLabel="Bookmark this page"
          onAdd={() =>
            void addBookmark(`page:${currentPage}`, `Page ${currentPage}`)
          }
          onJump={(cfi) => {
            const page = pageFromCfi(cfi)
            if (page !== null) goToPage(page)
          }}
          onRemove={(cfi) => void removeBookmark(cfi)}
        />
      )}

      {/* Click-outside dismisses the bookmarks panel; above the pages,
          below the header and panel. */}
      {bookmarksOpen && (
        <div
          aria-hidden="true"
          className="absolute inset-x-0 top-11 bottom-0 z-10"
          onClick={() => setBookmarksOpen(false)}
        />
      )}

      {status === 'loading' && (
        <div className="absolute inset-0 z-10 flex items-center justify-center text-sm text-muted-foreground">
          Opening PDF...
        </div>
      )}
      {status === 'error' && (
        <div className="absolute inset-0 z-10 flex items-center justify-center text-sm text-muted-foreground">
          Could not open this PDF.
        </div>
      )}

      <PageNumberOverlay
        mode={pageNumberMode}
        text={
          status === 'ready' && numPages > 0
            ? `Page ${currentPage} of ${numPages}`
            : null
        }
      />
    </div>
  )
}
