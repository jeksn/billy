import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import {
  BookIcon,
  BookOpenIcon,
  EjectIcon,
  FilePlus2Icon,
  SearchIcon,
  SettingsIcon,
  TabletIcon,
  XIcon,
} from 'lucide-react'

import { cn } from 'cn'

import { BookCard } from '@/components/book-card'
import { BookContextMenu } from '@/components/book-context-menu'
import { BookDetailsSheet } from '@/components/book-details-sheet'
import { BookList } from '@/components/book-list'
import { ConfirmDeleteDialog } from '@/components/confirm-delete-dialog'
import { LibrarySetup } from '@/components/library-setup'
import { PdfReaderView } from '@/components/pdf-reader-view'
import { ReaderView } from '@/components/reader-view'
import { SettingsDialog } from '@/components/settings-dialog'
import {
  EMPTY_FILTERS,
  SearchPalette,
  hasActiveFilters,
  type Filters,
} from '@/components/search-palette'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { usePersistentState } from '@/hooks/use-persistent-state'
import { renderPdfCover } from '@/lib/pdf-cover'
import { normalizeTitle, deviceTitlePortion } from '@/lib/matching'
import {
  overridesFor,
  sendOptionsFor,
  settingsFor,
  type DeviceSettings,
} from '@/lib/device-settings'
import {
  deleteBook,
  ejectDevice,
  getBooks,
  getAppState,
  importFiles,
  importFolder,
  importFromCalibre,
  openBook,
  pickBookFiles,
  pickFolder,
  getDevices,
  listDeviceBooks,
  sendToDevice,
  setLibrary,
  updateBookMetadata,
  type AppStateSummary,
  type Book,
  type ImportEvent,
  type ReaderDevice,
} from '@/lib/api'
import {
  clearProgress,
  isInProgress,
  loadAllProgress,
  migrateLegacyProgress,
  saveProgress,
  statusOf,
  type ReadingProgress,
} from '@/lib/progress'

type ViewMode = 'grid' | 'list'
type GridSize = 'small' | 'medium' | 'large'

const GRID_SIZES: Record<GridSize, string> = {
  small:
    'grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10',
  medium:
    'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8',
  large:
    'grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5',
}

const IS_MAC = /Mac/i.test(navigator.userAgent)

export default function App() {
  const [summary, setSummary] = useState<AppStateSummary | null>(null)
  const [books, setBooks] = useState<Book[]>([])
  const [booksLoaded, setBooksLoaded] = useState(false)
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS)
  const [searchOpen, setSearchOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [readingBook, setReadingBook] = useState<Book | null>(null)
  const [progressMap, setProgressMap] = useState<
    Map<string, ReadingProgress>
  >(new Map())
  const [pendingDelete, setPendingDelete] = useState<Book | null>(null)
  const [devices, setDevices] = useState<ReaderDevice[]>([])
  const [deviceBooks, setDeviceBooks] = useState<Set<string>>(new Set())
  const [deviceTitles, setDeviceTitles] = useState<Set<string>>(new Set())

  const refreshDeviceBooks = useCallback(async (found: ReaderDevice[]) => {
    if (found.length === 0) {
      setDeviceBooks(new Set())
      setDeviceTitles(new Set())
      return
    }
    try {
      const lists = await Promise.all(
        found.map((device) => listDeviceBooks(device.path)),
      )
      const names = lists.flat()
      setDeviceBooks(new Set(names))
      setDeviceTitles(
        new Set(names.map((name) => normalizeTitle(deviceTitlePortion(name)))),
      )
    } catch {
      setDeviceBooks(new Set())
      setDeviceTitles(new Set())
    }
  }, [])

  useEffect(() => {
    const poll = () => {
      getDevices()
        .then((found) => {
          setDevices(found)
          // Always rescan the devices: cheap (a directory walk), and it
          // keeps the on-device markers fresh without state gating.
          void refreshDeviceBooks(found)
        })
        .catch(() => {})
    }
    poll()
    const timer = window.setInterval(poll, 5000)
    return () => window.clearInterval(timer)
  }, [refreshDeviceBooks])

  const isOnDevice = useCallback(
    (book: Book) => {
      const base = (book.path.split('/').pop() ?? '').replace(
        /\.(epub|pdf)$/i,
        '',
      )
      if (deviceBooks.has(base.trim().toLowerCase())) return true
      return deviceTitles.has(normalizeTitle(book.title))
    },
    [deviceBooks, deviceTitles],
  )

  // The on-device filter is meaningless once every reader is unplugged, so
  // neutralise it during render rather than in an effect: no reader, no
  // filtering, and the dialog never shows a choice that cannot do anything.
  const activeFilters = useMemo(
    () =>
      devices.length > 0 || filters.device === 'all'
        ? filters
        : { ...filters, device: 'all' as const },
    [filters, devices.length],
  )

  const handleEject = async (device: ReaderDevice) => {
    try {
      await ejectDevice(device.path)
      toast.success(`Ejected ${device.label}`)
    } catch (error) {
      toast.error(String(error))
    }
  }

  const handleSend = async (book: Book, device: ReaderDevice) => {
    const settings = settingsFor(device.kind, deviceSettings)
    // A send rewrites the cover and can convert to KEPUB, so it is slow enough
    // to need feedback while it runs: one toast that turns into the result.
    const toastId = toast.loading(
      `Sending "${book.title}" to ${device.label}...`,
    )
    try {
      const result = await sendToDevice(
        book.id,
        device.path,
        sendOptionsFor(settings, device),
      )
      await refreshDeviceBooks(devices)
      // Show where the file actually landed: the folder decides whether the
      // reader's shelf lists the book at all.
      const location = result.path.startsWith(device.path)
        ? result.path.slice(device.path.length).replace(/^\//, '')
        : result.path
      const options = {
        id: toastId,
        description: result.warning
          ? `${location} — ${result.warning}`
          : location,
        duration: 10000,
        action: {
          label: 'Show in Finder',
          onClick: () => {
            void revealItemInDir(result.path).catch((error) =>
              toast.error(String(error)),
            )
          },
        },
      }
      if (result.warning) {
        toast.warning(`Sent "${book.title}" to ${device.label}`, options)
      } else {
        toast.success(`Sent "${book.title}" to ${device.label}`, options)
      }
    } catch (error) {
      toast.error(`Could not send "${book.title}" to ${device.label}`, {
        id: toastId,
        description: String(error),
        duration: 10000,
      })
    }
  }

  const refreshProgress = useCallback(async () => {
    setProgressMap(await loadAllProgress())
  }, [])

  useEffect(() => {
    void (async () => {
      await migrateLegacyProgress()
      await refreshProgress()
    })()
  }, [refreshProgress])
  const [viewMode, setViewMode] = usePersistentState<ViewMode>(
    'billy.viewMode',
    'grid',
  )
  const [gridSize, setGridSize] = usePersistentState<GridSize>(
    'billy.gridSize',
    'medium',
  )
  const [sortMode, setSortMode] = usePersistentState<SortMode>(
    'billy.sortMode',
    'author',
  )
  const [hideRead, setHideRead] = usePersistentState<boolean>(
    'billy.hideRead',
    false,
  )
  // Per-device-family upload overrides. Empty by default: every reader starts
  // from the profile its hardware reports (screen size, KEPUB support).
  const [deviceSettings, setDeviceSettings] = usePersistentState<
    Record<string, Partial<DeviceSettings>>
  >('billy.deviceSettings', {})
  const [selectedBook, setSelectedBook] = useState<Book | null>(null)
  const [importing, setImporting] = useState<{
    current: number
    total: number
  } | null>(null)
  const [dragOver, setDragOver] = useState(false)

  const attemptedCoversRef = useRef(new Set<string>())

  const refreshBooks = useCallback(async () => {
    try {
      let list = await getBooks()
      setBooks(list)

      // Generate covers for PDFs that lack one, using pdf.js in the webview.
      const targets = list.filter(
        (book) =>
          book.format === 'pdf' &&
          !book.cover &&
          !attemptedCoversRef.current.has(book.id),
      )
      for (const book of targets) {
        attemptedCoversRef.current.add(book.id)
      }
      let generated = 0
      for (const book of targets) {
        try {
          await renderPdfCover(book)
          generated++
        } catch {
          // Skip books that fail to render; they keep the placeholder cover.
        }
      }
      if (generated > 0) {
        list = await getBooks()
        setBooks(list)
        toast.success(
          generated === 1
            ? 'Generated 1 PDF cover'
            : `Generated ${generated} PDF covers`,
        )
      }
    } catch (error) {
      toast.error(String(error))
    } finally {
      setBooksLoaded(true)
    }
  }, [])

  useEffect(() => {
    getAppState()
      .then(async (state) => {
        setSummary(state)
        if (state.libraryPath) {
          await refreshBooks()
        } else {
          setBooksLoaded(true)
        }
      })
      .catch((error) => {
        toast.error(String(error))
        setBooksLoaded(true)
      })
  }, [refreshBooks])

  const chooseLibrary = async () => {
    const path = await pickFolder()
    if (!path) return
    try {
      const state = await setLibrary(path)
      setSummary(state)
      await refreshBooks()
      toast.success('Library ready')
    } catch (error) {
      toast.error(String(error))
    }
  }

  const runImport = async (
    start: (onEvent: (event: ImportEvent) => void) => Promise<void>,
  ) => {
    setImporting({ current: 0, total: 0 })
    const result = { imported: 0, skipped: 0, failed: 0 }
    const failures: string[] = []
    try {
      await start((event) => {
        if (event.event === 'Progress') {
          setImporting({
            current: event.data.current,
            total: event.data.total,
          })
        } else if (event.event === 'Imported') {
          result.imported++
        } else if (event.event === 'Skipped') {
          result.skipped++
        } else if (event.event === 'Failed') {
          result.failed++
          if (failures.length < 3) {
            failures.push(`${event.data.file}: ${event.data.error}`)
          }
        }
      })
      if (result.imported > 0) {
        const parts = [`${result.imported} imported`]
        if (result.skipped > 0) parts.push(`${result.skipped} skipped`)
        if (result.failed > 0) parts.push(`${result.failed} failed`)
        toast.success(parts.join(', '))
      } else if (result.skipped > 0) {
        toast.info(`No new books — ${result.skipped} already in the library`)
      }
      if (result.failed > 0) {
        toast.error(`${result.failed} file(s) failed to import`, {
          description: failures.join('\n'),
        })
      }
      await refreshBooks()
      await refreshProgress()
    } catch (error) {
      toast.error(String(error))
    } finally {
      setImporting(null)
    }
  }

  const importPickedFiles = async () => {
    const paths = await pickBookFiles()
    if (paths.length === 0) return
    await runImport((onEvent) => importFiles(paths, onEvent))
  }

  const importPickedFolder = async () => {
    const path = await pickFolder('Choose a folder to import from')
    if (!path) return
    await runImport((onEvent) => importFolder(path, onEvent))
  }

  const importCalibreLibrary = async (calibrePath?: string) => {
    const path = calibrePath ?? (await pickFolder('Select your Calibre Library folder'))
    if (!path) return
    await runImport((onEvent) => importFromCalibre(path, onEvent))
  }

  const handleDroppedPaths = (paths: string[]) => {
    if (!summary?.libraryPath) {
      toast.info('Choose a library folder first')
      return
    }
    if (importing !== null) {
      toast.info('An import is already in progress')
      return
    }
    const files = paths.filter((path) => /\.(epub|pdf)$/i.test(path))
    if (files.length === 0) {
      toast.info('Only EPUB or PDF files can be imported')
      return
    }
    void runImport((onEvent) => importFiles(files, onEvent))
  }

  // The webview listener is registered once, so it reads the latest handler
  // through this ref.
  const dropHandlerRef = useRef(handleDroppedPaths)
  useEffect(() => {
    dropHandlerRef.current = handleDroppedPaths
  })

  useEffect(() => {
    const unlistenPromise = getCurrentWebview().onDragDropEvent((event) => {
      const payload = event.payload
      if (payload.type === 'drop') {
        setDragOver(false)
        dropHandlerRef.current(payload.paths)
      } else if (payload.type === 'leave') {
        setDragOver(false)
      } else {
        setDragOver(true)
      }
    })
    // Keep the webview from navigating to the dropped file.
    const preventDefault = (event: DragEvent) => event.preventDefault()
    window.addEventListener('dragover', preventDefault)
    window.addEventListener('drop', preventDefault)
    return () => {
      void unlistenPromise.then((unlisten) => unlisten())
      window.removeEventListener('dragover', preventDefault)
      window.removeEventListener('drop', preventDefault)
    }
  }, [])

  const sortedBooks = useMemo(
    () => sortBooks(books, sortMode),
    [books, sortMode],
  )

  const filtered = useMemo(() => {
    const q = activeFilters.query.trim().toLowerCase()
    return sortedBooks.filter((book) => {
      if (
        q &&
        !book.title.toLowerCase().includes(q) &&
        !(book.author ?? '').toLowerCase().includes(q)
      ) {
        return false
      }
      if (
        activeFilters.authors.length > 0 &&
        !activeFilters.authors.includes(book.author ?? '')
      ) {
        return false
      }
      if (
        activeFilters.formats.length > 0 &&
        !activeFilters.formats.includes(book.format)
      ) {
        return false
      }
      if (
        activeFilters.years.length > 0 &&
        !(
          book.year !== null && activeFilters.years.includes(String(book.year))
        )
      ) {
        return false
      }
      if (
        hideRead &&
        activeFilters.statuses.length === 0 &&
        statusOf(progressMap.get(book.id)) === 'completed'
      ) {
        return false
      }
      if (
        activeFilters.statuses.length > 0 &&
        !activeFilters.statuses.includes(statusOf(progressMap.get(book.id)))
      ) {
        return false
      }
      if (activeFilters.device !== 'all') {
        const onDevice = isOnDevice(book)
        if (activeFilters.device === 'on' ? !onDevice : onDevice) return false
      }
      return true
    })
  }, [sortedBooks, activeFilters, progressMap, hideRead, isOnDevice])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSearchOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const currentlyReading = useMemo(() => {
    return books
      .filter((book) => isInProgress(progressMap.get(book.id)))
      .sort(
        (a, b) =>
          (progressMap.get(b.id)?.at ?? 0) - (progressMap.get(a.id)?.at ?? 0),
      )
  }, [books, progressMap])

  if (summary === null || !booksLoaded) {
    return (
      <div className="grid grid-cols-2 gap-4 p-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8">
        {Array.from({ length: 12 }).map((_, i) => (
          <div key={i} className="flex flex-col gap-2">
            <Skeleton className="aspect-[2/3] rounded-md" />
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        ))}
      </div>
    )
  }

  if (!summary.libraryPath) {
    return <LibrarySetup onChoose={chooseLibrary} />
  }

  const handleDelete = async (book: Book) => {
    try {
      await deleteBook(book.id)
      setSelectedBook(null)
      await Promise.all([refreshBooks(), refreshProgress()])
      toast.success(`Deleted "${book.title}"`)
    } catch (error) {
      toast.error(String(error))
    }
  }

  const handleMetadataSave = async (
    book: Book,
    title: string,
    author: string | null,
    year: number | null,
  ): Promise<Book> => {
    try {
      const updated = await updateBookMetadata(book.id, title, author, year)
      setSelectedBook(updated)
      await refreshBooks()
      toast.success('Metadata updated')
      return updated
    } catch (error) {
      toast.error(String(error))
      throw error
    }
  }

  const handleMarkComplete = async (book: Book) => {
    await saveProgress(
      book.id,
      progressMap.get(book.id)?.cfi ?? null,
      100,
      Date.now(),
    )
    await refreshProgress()
    toast.success(`Marked "${book.title}" as completed`)
  }

  const handleMarkUnread = async (book: Book) => {
    await clearProgress(book.id)
    await refreshProgress()
    toast.success(`Marked "${book.title}" as unread`)
  }

  const handleReveal = (book: Book) => {
    revealItemInDir(book.path).catch((error) => toast.error(String(error)))
  }

  const readOrOpen = (book: Book) => {
    if (book.format === 'epub' || book.format === 'pdf') {
      setReadingBook(book)
    } else {
      openBook(book.path).catch((error) => toast.error(String(error)))
    }
  }

  const renderContextMenu = (
    book: Book,
    children: React.ReactNode,
    key?: string,
  ) => (
    <BookContextMenu
      key={key}
      book={book}
      progress={progressMap.get(book.id)}
      devices={devices}
      onRead={readOrOpen}
      onMarkComplete={handleMarkComplete}
      onMarkUnread={handleMarkUnread}
      onReveal={handleReveal}
      onDelete={setPendingDelete}
      onSend={(target, device) => void handleSend(target, device)}
    >
      {children}
    </BookContextMenu>
  )

  return (
    <div className="flex h-svh flex-col overflow-hidden">
      <header
        data-tauri-drag-region
        className={cn(
          'flex shrink-0 items-center gap-3 bg-muted/40 px-6 py-3.5 backdrop-blur',
          IS_MAC && 'pl-20',
        )}
      >
        <div className="ml-auto flex items-center gap-3">
          {importing && (
            <span className="flex shrink-0 items-center gap-2 text-sm text-muted-foreground">
              <Spinner />
              {importing.total > 0
                ? `Importing ${importing.current}/${importing.total}`
                : 'Importing...'}
            </span>
          )}

          {devices.map((device) => (
            <DropdownMenu key={device.path}>
              <DropdownMenuTrigger
                render={
                  <Button variant="outline">
                    <TabletIcon data-icon="inline-start" />
                    {device.label}
                  </Button>
                }
              />
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuGroup>
                  <DropdownMenuLabel>{device.name}</DropdownMenuLabel>
                  <DropdownMenuItem onClick={() => setSettingsOpen(true)}>
                    <SettingsIcon data-icon="inline-start" />
                    Device settings...
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => void handleEject(device)}>
                    <EjectIcon data-icon="inline-start" />
                    Eject
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ))}

          <Button
            variant="outline"
            onClick={() => setSearchOpen(true)}
            className="justify-start font-normal text-muted-foreground"
          >
            <SearchIcon data-icon="inline-start" />
            {hasActiveFilters(activeFilters) ? 'Filtered' : 'Search books...'}
            <span className="ml-auto text-xs tracking-widest">
              {IS_MAC ? '⌘K' : 'Ctrl K'}
            </span>
          </Button>

          {hasActiveFilters(activeFilters) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setFilters(EMPTY_FILTERS)}
            >
              <XIcon data-icon="inline-start" />
              Clear
            </Button>
          )}

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button disabled={importing !== null}>
                  <FilePlus2Icon data-icon="inline-start" />
                  Import
                </Button>
              }
            />
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onClick={() => void importPickedFiles()}>
                Add files...
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => void importPickedFolder()}>
                Add from folder...
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            variant="ghost"
            size="icon"
            onClick={() => setSettingsOpen(true)}
          >
            <SettingsIcon />
            <span className="sr-only">Settings</span>
          </Button>
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto overscroll-none bg-muted/40 p-6">
        {currentlyReading.length > 0 && !hasActiveFilters(activeFilters) && (
          <section className="mb-6 flex flex-col gap-3 rounded-xl border bg-background/70 p-4">
            <h2 className="text-sm font-medium">Continue reading</h2>
            <div className={cn('grid gap-4', GRID_SIZES[gridSize])}>
              {currentlyReading.map((book) =>
                renderContextMenu(
                  book,
                  <BookCard
                    book={book}
                    progress={progressMap.get(book.id)}
                    onDevice={isOnDevice(book)}
                    showProgressPercent
                    onSelect={() => setReadingBook(book)}
                  />,
                  book.id,
                ),
              )}
            </div>
          </section>
        )}

        {filtered.length === 0 ? (
        books.length === 0 ? (
          <Empty className="min-h-96 border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <BookIcon />
              </EmptyMedia>
              <EmptyTitle>No books yet</EmptyTitle>
              <EmptyDescription>
                Drag an EPUB or PDF onto the window, or use the Import button.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              {summary.calibreLibraryPath ? (
                <>
                  <Button onClick={() => void importCalibreLibrary(summary.calibreLibraryPath!)}>
                    <BookOpenIcon data-icon="inline-start" />
                    Migrate from Calibre
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    Found your Calibre library at {summary.calibreLibraryPath}
                  </span>
                </>
              ) : (
                <Button onClick={() => void importPickedFiles()}>
                  <FilePlus2Icon data-icon="inline-start" />
                  Import books
                </Button>
              )}
            </EmptyContent>
          </Empty>
        ) : (
          <Empty className="min-h-96 border">
            <EmptyHeader>
              <EmptyTitle>No matches</EmptyTitle>
              <EmptyDescription>
              Nothing matches your search and filters.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )
        ) : viewMode === 'list' ? (
          <BookList
            books={filtered}
            onSelect={setSelectedBook}
            progressMap={progressMap}
            rowWrapper={renderContextMenu}
            isOnDevice={isOnDevice}
          />
        ) : (
          <div className={cn('grid gap-4', GRID_SIZES[gridSize])}>
            {filtered.map((book) =>
              renderContextMenu(
                book,
                <BookCard
                  key={book.id}
                  book={book}
                  progress={progressMap.get(book.id)}
                  onDevice={isOnDevice(book)}
                  onSelect={() => setSelectedBook(book)}
                />,
                book.id,
              ),
            )}
          </div>
        )}
      </main>

      <footer className="shrink-0 bg-muted/40 px-6 py-1.5 text-xs text-muted-foreground backdrop-blur">
        {filtered.length === books.length
          ? `${books.length} ${books.length === 1 ? 'book' : 'books'}`
          : `${filtered.length} of ${books.length} books`}
      </footer>

      <SearchPalette
        open={searchOpen}
        onOpenChange={setSearchOpen}
        books={books}
        results={filtered}
        progressMap={progressMap}
        filters={activeFilters}
        onFiltersChange={setFilters}
        devices={devices}
        isOnDevice={isOnDevice}
        onOpenBook={(book) => setSelectedBook(book)}
        onReadBook={(book) => setReadingBook(book)}
      />

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        libraryPath={summary.libraryPath}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        gridSize={gridSize}
        onGridSizeChange={setGridSize}
        sortMode={sortMode}
        onSortModeChange={setSortMode}
        hideRead={hideRead}
        onHideReadChange={setHideRead}
        devices={devices}
        deviceSettings={deviceSettings}
        onDeviceSettingsChange={(kind, next) =>
          setDeviceSettings((current) => ({
            ...current,
            [kind]: overridesFor(kind, next),
          }))
        }
        onChooseLibrary={() => {
          setSettingsOpen(false)
          void chooseLibrary()
        }}
        onImportFromCalibre={() => {
          setSettingsOpen(false)
          void importCalibreLibrary()
        }}
      />

      <BookDetailsSheet
        book={selectedBook}
        progress={
          selectedBook ? progressMap.get(selectedBook.id) : undefined
        }
        onClose={() => setSelectedBook(null)}
        onDelete={handleDelete}
        onMetadataSave={handleMetadataSave}
        onRead={(book) => {
          setSelectedBook(null)
          setReadingBook(book)
        }}
        onMarkRead={handleMarkComplete}
        onMarkUnread={handleMarkUnread}
      />

      {readingBook &&
        (readingBook.format === 'pdf' ? (
          <PdfReaderView
            key={readingBook.id}
            book={readingBook}
            resumeCfi={progressMap.get(readingBook.id)?.cfi ?? null}
            onClose={() => {
              setReadingBook(null)
              void refreshProgress()
            }}
          />
        ) : (
          <ReaderView
            key={readingBook.id}
            book={readingBook}
            resumeCfi={progressMap.get(readingBook.id)?.cfi ?? null}
            onClose={() => {
              setReadingBook(null)
              void refreshProgress()
            }}
          />
        ))}

      <ConfirmDeleteDialog
        book={pendingDelete}
        onConfirm={(book) => {
          setPendingDelete(null)
          void handleDelete(book)
        }}
        onCancel={() => setPendingDelete(null)}
      />

      {dragOver && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/80">
          <div className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed border-primary bg-background px-12 py-10">
            <FilePlus2Icon className="size-10 text-primary" />
            <p className="text-lg font-medium">Drop to import</p>
            <p className="text-sm text-muted-foreground">EPUB or PDF files</p>
          </div>
        </div>
      )}
    </div>
  )
}

export type SortMode = 'author' | 'title' | 'recent' | 'year'

function sortBooks(books: Book[], mode: SortMode): Book[] {
  const sorted = [...books]
  switch (mode) {
    case 'title':
      sorted.sort(
        (a, b) =>
          a.title.localeCompare(b.title) ||
          (a.author ?? '').localeCompare(b.author ?? ''),
      )
      break
    case 'recent':
      sorted.sort((a, b) => b.importedAt.localeCompare(a.importedAt))
      break
    case 'year':
      sorted.sort(
        (a, b) =>
          (b.year ?? -1) - (a.year ?? -1) || a.title.localeCompare(b.title),
      )
      break
    case 'author':
      sorted.sort((a, b) => {
        const authorA = (a.author ?? '\uffff').toLowerCase()
        const authorB = (b.author ?? '\uffff').toLowerCase()
        if (authorA !== authorB) return authorA.localeCompare(authorB)
        return a.title.localeCompare(b.title)
      })
      break
  }
  return sorted
}
