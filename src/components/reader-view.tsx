import 'foliate-js/view.js'
import {
  ArrowLeftIcon,
  BookmarkIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Columns2Icon,
  ListIcon,
  MinusIcon,
  PaletteIcon,
  PlusIcon,
  Rows3Icon,
  SearchIcon,
  XIcon,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from 'cn'
import { BookmarksPanel } from '@/components/reader-bookmarks'
import {
  PageNumberModeButton,
  PageNumberOverlay,
} from '@/components/reader-page-numbers'
import { useBookmarks } from '@/hooks/use-bookmarks'
import { usePageNumberMode } from '@/hooks/use-page-number-mode'
import { usePersistentState } from '@/hooks/use-persistent-state'
import { saveProgress } from '@/lib/progress'
import { readBookFile, type Book } from '@/lib/api'
import {
  drawMatchHighlight,
  SEARCH_ANNOTATION_PREFIX,
  type HighlightRect,
} from '@/lib/foliate-search-highlight'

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
  /** Current TOC chapter, used as the bookmark label. */
  tocItem?: { label?: string } | null
}

interface SearchExcerpt {
  pre: string
  match: string
  post: string
}

interface SearchResultItem {
  cfi: string
  excerpt: SearchExcerpt
}

interface SearchGroup {
  label: string
  items: SearchResultItem[]
}

/** Events yielded by foliate's book-wide search generator. */
type SearchEvent =
  | { progress: number }
  | { label: string; subitems: SearchResultItem[] }
  | { cfi: string; excerpt: SearchExcerpt }
  | 'done'

interface FoliateRenderer extends HTMLElement {
  setStyles?: (css: string) => void
  /** Pages in the current section, including the two margin pages. */
  readonly pages?: number
  getContents?: () => {
    index: number
    overlayer: {
      add: (
        key: string,
        range: Range,
        draw: (rects: HighlightRect[]) => SVGElement,
      ) => void
      remove: (key: string) => void
    }
    doc: Document
  }[]
}

interface FoliateView extends HTMLElement {
  open(target: File | Blob): Promise<void>
  goTo(target: string | number): Promise<void>
  prev(): Promise<void>
  next(): Promise<void>
  goLeft(): Promise<void>
  goRight(): Promise<void>
  /** Book-wide search; yields progress, per-chapter result groups, 'done'. */
  search(opts: { query: string }): AsyncGenerator<SearchEvent, void, unknown>
  /** Remove search highlights from the rendered pages. */
  clearSearch(): void
  addAnnotation(annotation: { value: string }, remove?: boolean): Promise<void>
  resolveNavigation(target: string): {
    index: number
    anchor: (doc: Document) => Range
  } | null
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
  /** Which left panel is open; only one at a time. */
  const [panel, setPanel] = useState<'toc' | 'bookmarks' | 'search' | null>(null)
  const [positionLabel, setPositionLabel] = useState<string | null>(null)
  /** Current position, for bookmarking: CFI plus a human label. */
  const [currentPosition, setCurrentPosition] = useState<{
    cfi: string
    label: string
  } | null>(null)
  const { bookmarks, add: addBookmark, remove: removeBookmark } = useBookmarks(
    book.id,
  )
  const [searchQuery, setSearchQuery] = useState('')
  const [searchGroups, setSearchGroups] = useState<SearchGroup[]>([])
  const [searching, setSearching] = useState(false)
  const [searchProgress, setSearchProgress] = useState(0)
  const [searched, setSearched] = useState(false)
  /** In-flight search, so jumps and new searches wait for it to finish. */
  const searchTaskRef = useRef<Promise<void> | null>(null)
  /** Incremented to cancel an in-flight search run. */
  const searchRunRef = useRef(0)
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
    // Draw search matches as selection-style highlights instead of
    // foliate's hardcoded red outline boxes (see
    // src/lib/foliate-search-highlight.ts). Non-search annotations keep
    // foliate's own drawing.
    const addAnnotation = view.addAnnotation.bind(view)
    view.addAnnotation = async (annotation, remove) => {
      const { value } = annotation
      if (!value.startsWith(SEARCH_ANNOTATION_PREFIX)) {
        return addAnnotation(annotation, remove)
      }
      const resolved = view.resolveNavigation(
        value.slice(SEARCH_ANNOTATION_PREFIX.length),
      )
      // Yield a microtask like foliate's own addAnnotation does. When a
      // section loads, create-overlayer calls this before the renderer has
      // swapped in the new view, so a synchronous getContents() lookup sees
      // the old section and the highlight is silently dropped.
      await Promise.resolve()
      const target = resolved
        ? view.renderer.getContents?.().find(
            (x) => x.index === resolved.index && x.overlayer,
          )
        : undefined
      if (!resolved || !target) return
      if (remove) {
        target.overlayer.remove(value)
        return
      }
      target.overlayer.add(value, resolved.anchor(target.doc), drawMatchHighlight)
    }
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
        setCurrentPosition({
          cfi: detail.cfi,
          label:
            detail.tocItem?.label ??
            `${Math.round((detail.fraction ?? 0) * 100)}%`,
        })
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

  const closeSearch = useCallback(() => {
    // Cancel any scan still running and drop its highlights and results.
    searchRunRef.current += 1
    setSearching(false)
    setSearchGroups([])
    setSearched(false)
    setSearchProgress(0)
    viewRef.current?.clearSearch()
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const view = viewRef.current
      if (!view) return
      if (event.key === 'Escape') {
        // Escape closes an open panel before it closes the reader.
        if (panel !== null) {
          if (panel === 'search') closeSearch()
          setPanel(null)
        } else {
          onClose()
        }
        return
      }
      // Don't turn pages while typing in the search field.
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        return
      }
      if (event.key === 'ArrowRight') {
        void view.goRight()
      } else if (event.key === 'ArrowLeft') {
        void view.goLeft()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, panel, closeSearch])

  const togglePanel = (next: 'toc' | 'bookmarks' | 'search') => {
    const closing = panel === next
    // Leaving the search panel (including toggling it shut) drops its
    // highlights and cancels any run still scanning the book.
    if (panel === 'search' && (next !== 'search' || closing)) closeSearch()
    setPanel(closing ? null : next)
  }

  const runSearch = async () => {
    const view = viewRef.current
    const query = searchQuery.trim()
    if (!view || !query || searching) return
    setSearching(true)
    setSearchProgress(0)
    setSearchGroups([])
    setSearched(true)
    // Let a cancelled run unwind before starting another one; two foliate
    // searches on the same view fight over the highlight annotations.
    if (searchTaskRef.current) await searchTaskRef.current
    const runId = ++searchRunRef.current
    const groups: SearchGroup[] = []
    const task: Promise<void> = (async () => {
      try {
        for await (const event of view.search({ query })) {
          if (runId !== searchRunRef.current) {
            view.clearSearch()
            return
          }
          if (event === 'done') break
          if ('progress' in event) {
            setSearchProgress(event.progress)
          } else if ('subitems' in event) {
            groups.push({ label: event.label, items: event.subitems })
            setSearchGroups([...groups])
          }
        }
      } catch (error) {
        if (runId === searchRunRef.current) {
          toast.error(`Search failed: ${String(error)}`)
        }
      } finally {
        if (runId === searchRunRef.current) {
          searchTaskRef.current = null
          setSearching(false)
        }
      }
    })()
    searchTaskRef.current = task
    await task
  }

  /**
   * Jump to a search result. A click that lands while the search is still
   * streaming its results waits for it to finish first — navigating
   * mid-search loses the navigation (the first click after searching
   * otherwise appears dead).
   */
  const jumpToResult = async (cfi: string) => {
    const view = viewRef.current
    if (!view) return
    if (searchTaskRef.current) await searchTaskRef.current
    await view.goTo(cfi)
  }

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
            onClick={() => togglePanel('bookmarks')}
          >
            <BookmarkIcon
              className={
                currentPosition &&
                bookmarks.some((b) => b.cfi === currentPosition.cfi)
                  ? 'fill-current'
                  : undefined
              }
            />
            <span className="sr-only">Toggle bookmarks</span>
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => togglePanel('search')}
          >
            <SearchIcon />
            <span className="sr-only">Search in book</span>
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => togglePanel('toc')}
          >
            {panel === 'toc' ? <XIcon /> : <ListIcon />}
            <span className="sr-only">Toggle table of contents</span>
          </Button>
        </div>
      </header>

      {panel === 'toc' && (
        <nav className="absolute top-11 bottom-0 left-0 z-20 w-64 overflow-y-auto border-r bg-background/90 p-2 backdrop-blur">
          <TocList
            items={toc}
            onNavigate={(href) => {
              void viewRef.current?.goTo(href)
            }}
          />
        </nav>
      )}

      {panel === 'bookmarks' && (
        <BookmarksPanel
          bookmarks={bookmarks}
          currentCfi={currentPosition?.cfi ?? null}
          addLabel="Bookmark this page"
          onAdd={() => {
            if (currentPosition) {
              void addBookmark(currentPosition.cfi, currentPosition.label)
            }
          }}
          onJump={(cfi) => void viewRef.current?.goTo(cfi)}
          onRemove={(cfi) => void removeBookmark(cfi)}
        />
      )}

      {panel === 'search' && (
        <nav className="absolute top-11 bottom-0 left-0 z-20 flex w-72 flex-col border-r bg-background/90 backdrop-blur">
          <form
            className="flex items-center gap-1 p-2"
            onSubmit={(event) => {
              event.preventDefault()
              void runSearch()
            }}
          >
            <Input
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search in book..."
              aria-label="Search in book"
              autoFocus
            />
            <Button
              type="submit"
              variant="ghost"
              size="icon-sm"
              disabled={searching || !searchQuery.trim()}
            >
              <SearchIcon />
              <span className="sr-only">Search</span>
            </Button>
          </form>
          <div className="flex-1 overflow-y-auto px-2 pb-2">
            {searching && (
              <p className="px-2 py-1 text-xs text-muted-foreground">
                Searching... {Math.round(searchProgress * 100)}%
              </p>
            )}
            {!searching && searched && searchGroups.length === 0 && (
              <p className="px-2 py-1 text-xs text-muted-foreground">
                No matches.
              </p>
            )}
            {searchGroups.map((group, groupIndex) => (
              <div key={`${group.label}-${groupIndex}`}>
                <p className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                  {group.label || 'Unknown chapter'}
                </p>
                <ul className="flex flex-col">
                  {group.items.map((item) => (
                    <li key={item.cfi}>
                      <button
                        type="button"
                        className="w-full cursor-pointer rounded px-2 py-1 text-left text-xs hover:bg-accent"
                        onClick={() => void jumpToResult(item.cfi)}
                      >
                        {item.excerpt.pre}
                        <mark className="rounded-sm bg-primary/20 text-foreground">
                          {item.excerpt.match}
                        </mark>
                        {item.excerpt.post}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </nav>
      )}

      {/* Click-outside dismisses an open panel; sits above the book but
          below the header and panels, and before the page-turn buttons in
          DOM order so those stay clickable. */}
      {panel !== null && (
        <div
          aria-hidden="true"
          className="absolute inset-x-0 top-11 bottom-0 z-10"
          onClick={() => {
            if (panel === 'search') closeSearch()
            setPanel(null)
          }}
        />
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
