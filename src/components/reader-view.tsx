import 'foliate-js/view.js'
import {
  ArrowLeftIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Columns2Icon,
  ListIcon,
  MinusIcon,
  PaletteIcon,
  PlusIcon,
  Rows3Icon,
  XIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { cn } from 'cn'
import {
  PageNumberModeButton,
  PageNumberOverlay,
} from '@/components/reader-page-numbers'
import { usePageNumberMode } from '@/hooks/use-page-number-mode'
import { usePersistentState } from '@/hooks/use-persistent-state'
import { saveProgress } from '@/lib/progress'
import { readBookFile, type Book } from '@/lib/api'

interface TocItem {
  label: string
  href: string
  subitems?: TocItem[]
}

interface RelocateDetail {
  fraction?: number
  cfi?: string
  /** Publisher page number, when the EPUB carries a page list. */
  pageItem?: { label?: string } | null
  /** Current section index, for measuring characters per page. */
  section?: { current: number; total: number }
}

interface FoliateRenderer extends HTMLElement {
  setStyles?: (css: string) => void
  /** Pages in the current section, including the two margin pages. */
  readonly pages?: number
}

interface FoliateView extends HTMLElement {
  open(target: File | Blob): Promise<void>
  goTo(target: string | number): Promise<void>
  prev(): Promise<void>
  next(): Promise<void>
  goLeft(): Promise<void>
  goRight(): Promise<void>
  renderer: FoliateRenderer
  book: { toc?: TocItem[]; sections?: { size?: number }[] }
}

const IS_MAC = /Mac/i.test(navigator.userAgent)

type ReaderFlow = 'paginated' | 'scrolled'
type ReaderTheme = 'default' | 'paper' | 'dark'

const THEME_CYCLE: ReaderTheme[] = ['default', 'paper', 'dark']
const THEME_LABEL: Record<ReaderTheme, string> = {
  default: 'Default',
  paper: 'Paper',
  dark: 'Dark',
}

const THEME_CSS: Record<ReaderTheme, string> = {
  default: '',
  paper: 'background: #f3ead8; color: #43331c; color-scheme: light;',
  dark: 'background: #000; color: #d6d6da; color-scheme: dark;',
}

function contentCss(fontSize: number, theme: ReaderTheme) {
  // Publisher stylesheets often set absolute keyword sizes on the text
  // elements themselves (p.indent { font-size: small }), which WebKit
  // computes against the default size rather than the root's — so scaling
  // only html/body left the Aa buttons appearing dead (verified: html
  // computed to 32px at 200% while the text never changed). Impose a
  // relative scale on the common text elements instead; sup/sub are left
  // alone so footnotes keep the book's sizing.
  return `html { font-size: ${fontSize}% !important; ${THEME_CSS[theme]} }
body, p, li, dd, dt, blockquote, td, th, caption, div, section, article { font-size: 1em !important; }
h1 { font-size: 1.6em !important; }
h2 { font-size: 1.4em !important; }
h3 { font-size: 1.2em !important; }
h4 { font-size: 1.1em !important; }
h5, h6 { font-size: 1em !important; }`
}

/**
 * Position text for the bottom pill. Publisher page numbers win when the
 * book carries a page list. Otherwise pages are estimated Kindle-style from
 * the book's text length and the current section's characters per page —
 * reflowable EPUBs have no fixed pages, and the estimate shifts with font
 * and window size just like on those readers. Scrolled mode has no pages,
 * so it shows a percentage instead.
 *
 * `charsPerPage` smooths the per-section measurement across relocations so
 * the estimate does not jump every chapter; it resets when the book opens.
 */
function formatPositionLabel(
  view: FoliateView,
  detail: RelocateDetail,
  charsPerPage: { current: number },
): string | null {
  if (detail.pageItem?.label) return `Page ${detail.pageItem.label}`
  const fraction = detail.fraction
  if (fraction === undefined) return null
  if (view.renderer?.getAttribute('flow') === 'scrolled') {
    return `${Math.round(fraction * 100)}%`
  }
  const sections = view.book.sections ?? []
  const totalChars = sections.reduce((sum, s) => sum + (s?.size ?? 0), 0)
  const sectionChars = sections[detail.section?.current ?? 0]?.size ?? 0
  const textPages = Math.max(1, (view.renderer?.pages ?? 0) - 2)
  if (sectionChars > 0) {
    const measured = sectionChars / textPages
    charsPerPage.current =
      charsPerPage.current > 0
        ? charsPerPage.current * 0.7 + measured * 0.3
        : measured
  }
  const perPage = charsPerPage.current
  if (totalChars <= 0 || perPage <= 0) return null
  const totalPages = Math.max(1, Math.round(totalChars / perPage))
  const currentPage = Math.min(
    totalPages,
    Math.max(1, Math.floor((fraction * totalChars) / perPage) + 1),
  )
  return `Page ${currentPage} of ${totalPages}`
}


function TocList({
  items,
  onNavigate,
}: {
  items: TocItem[]
  onNavigate: (href: string) => void
}) {
  return (
    <ul className="flex flex-col">
      {items.map((item) => (
        <li key={item.href} className="flex flex-col">
          <button
            type="button"
            className="cursor-pointer truncate rounded px-2 py-1 text-left text-sm hover:bg-accent"
            onClick={() => onNavigate(item.href)}
            title={item.label}
          >
            {item.label}
          </button>
          {item.subitems && item.subitems.length > 0 && (
            <div className="ml-3 border-l pl-1">
              <TocList items={item.subitems} onNavigate={onNavigate} />
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}

export function ReaderView({
  book,
  resumeCfi,
  onClose,
}: {
  book: Book
  /** Saved location to restore, if the book has been started. */
  resumeCfi: string | null
  onClose: () => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<FoliateView | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [toc, setToc] = useState<TocItem[]>([])
  const [tocOpen, setTocOpen] = useState(false)
  const [positionLabel, setPositionLabel] = useState<string | null>(null)
  const [pageNumberMode, setPageNumberMode] = usePageNumberMode()
  const [storedFontSize, setFontSize] = usePersistentState<number>(
    'billy.reader.fontSize',
    100,
  )
  // Guard against stale or corrupt localStorage values (a non-number here
  // would produce invalid CSS and silently kill the whole style rule).
  const fontSize =
    typeof storedFontSize === 'number' && Number.isFinite(storedFontSize)
      ? storedFontSize
      : 100
  const [flow, setFlow] = usePersistentState<ReaderFlow>(
    'billy.reader.flow',
    'paginated',
  )
  const [theme, setTheme] = usePersistentState<ReaderTheme>(
    'billy.reader.theme',
    'default',
  )

  useEffect(() => {
    let cancelled = false
    const container = containerRef.current
    if (!container) return

    const view = document.createElement('foliate-view') as FoliateView
    // Custom elements are display:inline by default, where height is ignored.
    view.style.display = 'block'
    view.style.height = '100%'
    viewRef.current = view
    // Smoothed characters-per-page estimate for the page-number pill,
    // recalibrated from each section as it is read.
    const charsPerPage = { current: 0 }

    view.addEventListener('relocate', (event) => {
      const detail = (event as CustomEvent<RelocateDetail>).detail
      if (detail.cfi) {
        void saveProgress(
          book.id,
          detail.cfi,
          (detail.fraction ?? 0) * 100,
          Date.now(),
        )
      }
      setPositionLabel(formatPositionLabel(view, detail, charsPerPage))
    })

    container.appendChild(view)

    const open = async () => {
      try {
        const file = await readBookFile(book.path)
        if (cancelled) return
        await view.open(file)
        if (cancelled) {
          view.remove()
          return
        }
        const renderer = view.renderer
        // Book-like margins and a readable text column.
        renderer?.setAttribute?.('margin', '64px')
        renderer?.setAttribute?.('max-inline-size', '720px')
        renderer?.setAttribute?.('flow', flow)
        renderer?.setStyles?.(contentCss(fontSize, theme))
        setToc(view.book.toc ?? [])
        await view.goTo(resumeCfi ?? 0)
        setStatus('ready')
      } catch (error) {
        if (!cancelled) {
          setStatus('error')
          toast.error(`Failed to open book: ${String(error)}`)
        }
      }
    }
    void open()

    return () => {
      cancelled = true
      view.remove()
      viewRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id, book.path, resumeCfi])

  useEffect(() => {
    if (status !== 'ready') return
    viewRef.current?.renderer?.setStyles?.(contentCss(fontSize, theme))
  }, [fontSize, theme, status])

  useEffect(() => {
    viewRef.current?.renderer?.setAttribute?.('flow', flow)
  }, [flow, status])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const view = viewRef.current
      if (!view) return
      if (event.key === 'Escape') {
        onClose()
      } else if (event.key === 'ArrowRight') {
        void view.goRight()
      } else if (event.key === 'ArrowLeft') {
        void view.goLeft()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const adjustFont = (delta: number) => {
    setFontSize(Math.min(200, Math.max(60, fontSize + delta)))
  }

  return (
    <div
      className={cn(
        'reader-surface fixed inset-0 z-50 bg-background',
        theme === 'paper' && 'reader-surface-paper',
        theme === 'dark' && 'reader-surface-dark',
      )}
    >
      {/* Book content fills the entire window; chrome floats on top. */}
      <div ref={containerRef} className="absolute inset-0" />

      <header
        className={cn(
          'absolute inset-x-0 top-0 z-20 flex items-center gap-2 px-4 py-2',
          'bg-background/70 backdrop-blur',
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
          <span className="text-xs text-muted-foreground" aria-hidden="true">
            Aa
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => adjustFont(-10)}
          >
            <MinusIcon />
            <span className="sr-only">Decrease font size</span>
          </Button>
          <span className="min-w-10 text-center text-xs text-muted-foreground tabular-nums">
            {fontSize}%
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => adjustFont(10)}
          >
            <PlusIcon />
            <span className="sr-only">Increase font size</span>
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() =>
              setFlow((current) =>
                current === 'paginated' ? 'scrolled' : 'paginated',
              )
            }
          >
            {flow === 'scrolled' ? <Rows3Icon /> : <Columns2Icon />}
            <span className="sr-only">Toggle scrolled mode</span>
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() =>
              setTheme(
                (current) =>
                  THEME_CYCLE[
                    (THEME_CYCLE.indexOf(current) + 1) % THEME_CYCLE.length
                  ],
              )
            }
          >
            <PaletteIcon />
            <span className="sr-only">
              Reading theme: {THEME_LABEL[theme]}
            </span>
          </Button>
          <PageNumberModeButton
            mode={pageNumberMode}
            onChange={setPageNumberMode}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setTocOpen((open) => !open)}
          >
            {tocOpen ? <XIcon /> : <ListIcon />}
            <span className="sr-only">Toggle table of contents</span>
          </Button>
        </div>
      </header>

      {tocOpen && (
        <nav className="absolute top-11 bottom-0 left-0 z-20 w-64 overflow-y-auto border-r bg-background/90 p-2 backdrop-blur">
          <TocList
            items={toc}
            onNavigate={(href) => {
              void viewRef.current?.goTo(href)
            }}
          />
        </nav>
      )}

      {status === 'loading' && (
        <div className="absolute inset-0 z-10 flex items-center justify-center text-sm text-muted-foreground">
          Opening book...
        </div>
      )}
      {status === 'error' && (
        <div className="absolute inset-0 z-10 flex items-center justify-center text-sm text-muted-foreground">
          Could not open this book.
        </div>
      )}

      {status === 'ready' && (
        <>
          <button
            type="button"
            aria-label="Previous page"
            className={cn(
              'absolute inset-y-0 left-0 z-10 flex w-16 cursor-pointer items-center justify-start pl-2',
              'opacity-30 transition-opacity hover:opacity-100',
            )}
            onClick={() => void viewRef.current?.goLeft()}
          >
            <ChevronLeftIcon className="size-8" />
          </button>
          <button
            type="button"
            aria-label="Next page"
            className={cn(
              'absolute inset-y-0 right-0 z-10 flex w-16 cursor-pointer items-center justify-end pr-2',
              'opacity-30 transition-opacity hover:opacity-100',
            )}
            onClick={() => void viewRef.current?.goRight()}
          >
            <ChevronRightIcon className="size-8" />
          </button>
        </>
      )}

      <PageNumberOverlay mode={pageNumberMode} text={positionLabel} />
    </div>
  )
}
