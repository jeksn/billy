import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  BookIcon,
  ChevronDownIcon,
  SearchIcon,
  TabletIcon,
  XIcon,
} from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { coverUrl, type Book, type ReaderDevice } from '@/lib/api'
import { cn } from 'cn'
import { statusOf, type ReadingProgress } from '@/lib/progress'

const IS_MAC = /Mac/i.test(navigator.userAgent)

/** Whether a book is on the connected reader: any, on, or not on. */
export type DevicePresence = 'all' | 'on' | 'off'

export interface Filters {
  query: string
  authors: string[]
  formats: string[]
  years: string[]
  statuses: string[]
  device: DevicePresence
}

export const EMPTY_FILTERS: Filters = {
  query: '',
  authors: [],
  formats: [],
  years: [],
  statuses: [],
  device: 'all',
}

export function hasActiveFilters(filters: Filters): boolean {
  return (
    filters.query.trim() !== '' ||
    filters.authors.length > 0 ||
    filters.formats.length > 0 ||
    filters.years.length > 0 ||
    filters.statuses.length > 0 ||
    filters.device !== 'all'
  )
}

const STATUS_OPTIONS = [
  { value: 'unread', label: 'Unread' },
  { value: 'in-progress', label: 'In progress' },
  { value: 'completed', label: 'Completed' },
] as const

const FORMAT_OPTIONS = ['epub', 'pdf'] as const

function toggle(list: string[], value: string): string[] {
  return list.includes(value)
    ? list.filter((item) => item !== value)
    : [...list, value]
}

function facetCounts(books: Book[], key: (book: Book) => string | null) {
  const counts = new Map<string, number>()
  for (const book of books) {
    const value = key(book)
    if (value !== null) {
      counts.set(value, (counts.get(value) ?? 0) + 1)
    }
  }
  return counts
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border bg-background px-1 font-sans text-[10px] text-muted-foreground">
      {children}
    </kbd>
  )
}

function FilterMenu({
  label,
  active,
  children,
}: {
  label: string
  active: number
  children: ReactNode
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant={active > 0 ? 'secondary' : 'outline'}
            size="sm"
            className="h-7 gap-1 px-2 text-xs font-normal"
          >
            {label}
            {active > 0 && (
              <span className="text-[10px] text-muted-foreground">
                {active}
              </span>
            )}
            <ChevronDownIcon className="size-3 text-muted-foreground" />
          </Button>
        }
      />
      <DropdownMenuContent align="start" className="min-w-44">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface FilterChip {
  key: string
  label: string
  onRemove: () => void
}

export function SearchPalette({
  open,
  onOpenChange,
  books,
  results,
  progressMap,
  filters,
  onFiltersChange,
  devices,
  isOnDevice,
  onOpenBook,
  onReadBook,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  books: Book[]
  /** The library already filtered by `filters`, in the current sort order. */
  results: Book[]
  progressMap: Map<string, ReadingProgress>
  filters: Filters
  onFiltersChange: (filters: Filters) => void
  devices: ReaderDevice[]
  isOnDevice: (book: Book) => boolean
  onOpenBook: (book: Book) => void
  onReadBook: (book: Book) => void
}) {
  const listRef = useRef<HTMLDivElement>(null)
  const inputId = useId()
  const [selectedIndex, setSelectedIndex] = useState(0)

  const authors = useMemo(
    () =>
      [...facetCounts(books, (b) => b.author).entries()].sort(([a], [b]) =>
        a.localeCompare(b),
      ),
    [books],
  )
  const years = useMemo(
    () =>
      [
        ...facetCounts(books, (b) =>
          b.year === null ? null : String(b.year),
        ).entries(),
      ].sort(([a], [b]) => Number(b) - Number(a)),
    [books],
  )
  const formatCounts = useMemo(
    () => facetCounts(books, (b) => b.format),
    [books],
  )
  const statusCounts = useMemo(
    () =>
      facetCounts(books, (b) => statusOf(progressMap.get(b.id))),
    [books, progressMap],
  )
  const onDeviceCount = useMemo(
    () => books.filter(isOnDevice).length,
    [books, isOnDevice],
  )

  const activeIndex =
    results.length === 0 ? -1 : Math.min(selectedIndex, results.length - 1)
  const deviceName = devices.length === 1 ? devices[0].label : 'device'

  // Keep the keyboard-selected row visible while arrowing through results.
  useEffect(() => {
    if (!open || activeIndex < 0) return
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-index="${activeIndex}"]`,
    )
    row?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex, results])

  const updateFilters = (next: Filters) => {
    setSelectedIndex(0)
    onFiltersChange(next)
    // Keep keyboard flow in the search field after changing a filter.
    window.setTimeout(() => {
      document.getElementById(inputId)?.focus()
    }, 0)
  }

  const filterChips: FilterChip[] = []
  for (const author of filters.authors) {
    filterChips.push({
      key: `author:${author}`,
      label: `Author: ${author}`,
      onRemove: () =>
        updateFilters({
          ...filters,
          authors: filters.authors.filter((item) => item !== author),
        }),
    })
  }
  for (const format of filters.formats) {
    filterChips.push({
      key: `format:${format}`,
      label: `Format: ${format.toUpperCase()}`,
      onRemove: () =>
        updateFilters({
          ...filters,
          formats: filters.formats.filter((item) => item !== format),
        }),
    })
  }
  for (const status of filters.statuses) {
    const label =
      STATUS_OPTIONS.find((option) => option.value === status)?.label ?? status
    filterChips.push({
      key: `status:${status}`,
      label: `Status: ${label}`,
      onRemove: () =>
        updateFilters({
          ...filters,
          statuses: filters.statuses.filter((item) => item !== status),
        }),
    })
  }
  if (filters.device !== 'all') {
    filterChips.push({
      key: `device:${filters.device}`,
      label:
        filters.device === 'on'
          ? `On ${deviceName}`
          : `Not on ${deviceName}`,
      onRemove: () => updateFilters({ ...filters, device: 'all' }),
    })
  }
  for (const year of filters.years) {
    filterChips.push({
      key: `year:${year}`,
      label: `Year: ${year}`,
      onRemove: () =>
        updateFilters({
          ...filters,
          years: filters.years.filter((item) => item !== year),
        }),
    })
  }

  const choose = (book: Book, read: boolean) => {
    onOpenChange(false)
    if (read) onReadBook(book)
    else onOpenBook(book)
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (results.length > 0) {
        setSelectedIndex((index) => (Math.min(index, results.length - 1) + 1) % results.length)
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (results.length > 0) {
        setSelectedIndex(
          (index) =>
            (Math.max(0, Math.min(index, results.length - 1)) - 1 + results.length) %
            results.length,
        )
      }
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const book = results[activeIndex]
      if (!book) return
      choose(book, event.metaKey || event.ctrlKey)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      onOpenChange(false)
    } else if (
      event.key === 'Backspace' &&
      filters.query === '' &&
      filterChips.length > 0
    ) {
      event.preventDefault()
      filterChips[filterChips.length - 1].onRemove()
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="top-[12vh] flex max-h-[70vh] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
        overlayClassName="bg-black/20 supports-backdrop-filter:backdrop-blur-none"
        showCloseButton={false}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>Search books</DialogTitle>
          <DialogDescription>
            Search and filter your library. Results update as you type.
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-2 border-b px-3">
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
          <Input
            id={inputId}
            autoFocus
            value={filters.query}
            onChange={(event) =>
              updateFilters({ ...filters, query: event.target.value })
            }
            onKeyDown={handleKeyDown}
            placeholder="Search by title or author..."
            aria-label="Search books"
            className="h-11 border-0 bg-transparent px-0 text-base shadow-none focus-visible:border-transparent focus-visible:ring-0 md:text-sm dark:bg-transparent"
          />
          {filters.query !== '' && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Clear search text"
              onClick={() => updateFilters({ ...filters, query: '' })}
            >
              <XIcon />
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 border-b px-3 py-2">
          <FilterMenu label="Format" active={filters.formats.length}>
            <DropdownMenuGroup>
              <DropdownMenuLabel>Format</DropdownMenuLabel>
              {FORMAT_OPTIONS.map((format) => (
                <DropdownMenuCheckboxItem
                  key={format}
                  checked={filters.formats.includes(format)}
                  closeOnClick
                  onCheckedChange={() =>
                    updateFilters({
                      ...filters,
                      formats: toggle(filters.formats, format),
                    })
                  }
                >
                  <span className="flex-1">{format.toUpperCase()}</span>
                  <span className="text-xs text-muted-foreground">
                    {formatCounts.get(format) ?? 0}
                  </span>
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuGroup>
          </FilterMenu>

          <FilterMenu label="Status" active={filters.statuses.length}>
            <DropdownMenuGroup>
              <DropdownMenuLabel>Status</DropdownMenuLabel>
              {STATUS_OPTIONS.map((option) => (
                <DropdownMenuCheckboxItem
                  key={option.value}
                  checked={filters.statuses.includes(option.value)}
                  closeOnClick
                  onCheckedChange={() =>
                    updateFilters({
                      ...filters,
                      statuses: toggle(filters.statuses, option.value),
                    })
                  }
                >
                  <span className="flex-1">{option.label}</span>
                  <span className="text-xs text-muted-foreground">
                    {statusCounts.get(option.value) ?? 0}
                  </span>
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuGroup>
          </FilterMenu>

          {authors.length > 0 && (
            <FilterMenu label="Author" active={filters.authors.length}>
              <DropdownMenuGroup>
                <DropdownMenuLabel>Author</DropdownMenuLabel>
                <div className="max-h-64 overflow-y-auto">
                  {authors.map(([author, count]) => (
                    <DropdownMenuCheckboxItem
                      key={author}
                      checked={filters.authors.includes(author)}
                      closeOnClick
                      onCheckedChange={() =>
                        updateFilters({
                          ...filters,
                          authors: toggle(filters.authors, author),
                        })
                      }
                    >
                      <span className="max-w-48 flex-1 truncate" title={author}>
                        {author}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {count}
                      </span>
                    </DropdownMenuCheckboxItem>
                  ))}
                </div>
              </DropdownMenuGroup>
            </FilterMenu>
          )}

          {years.length > 0 && (
            <FilterMenu label="Year" active={filters.years.length}>
              <DropdownMenuGroup>
                <DropdownMenuLabel>Year</DropdownMenuLabel>
                <div className="max-h-64 overflow-y-auto">
                  {years.map(([year, count]) => (
                    <DropdownMenuCheckboxItem
                      key={year}
                      checked={filters.years.includes(year)}
                      closeOnClick
                      onCheckedChange={() =>
                        updateFilters({
                          ...filters,
                          years: toggle(filters.years, year),
                        })
                      }
                    >
                      <span className="flex-1">{year}</span>
                      <span className="text-xs text-muted-foreground">
                        {count}
                      </span>
                    </DropdownMenuCheckboxItem>
                  ))}
                </div>
              </DropdownMenuGroup>
            </FilterMenu>
          )}

          {devices.length > 0 && (
            <FilterMenu
              label="Device"
              active={filters.device === 'all' ? 0 : 1}
            >
              <DropdownMenuGroup>
                <DropdownMenuLabel>{deviceName}</DropdownMenuLabel>
                <DropdownMenuCheckboxItem
                  checked={filters.device === 'on'}
                  closeOnClick
                  onCheckedChange={(checked) =>
                    updateFilters({
                      ...filters,
                      device: checked ? 'on' : 'all',
                    })
                  }
                >
                  <span className="flex-1">On {deviceName}</span>
                  <span className="text-xs text-muted-foreground">
                    {onDeviceCount}
                  </span>
                </DropdownMenuCheckboxItem>
                <DropdownMenuCheckboxItem
                  checked={filters.device === 'off'}
                  closeOnClick
                  onCheckedChange={(checked) =>
                    updateFilters({
                      ...filters,
                      device: checked ? 'off' : 'all',
                    })
                  }
                >
                  <span className="flex-1">Not on {deviceName}</span>
                  <span className="text-xs text-muted-foreground">
                    {books.length - onDeviceCount}
                  </span>
                </DropdownMenuCheckboxItem>
              </DropdownMenuGroup>
            </FilterMenu>
          )}

          {hasActiveFilters(filters) && (
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto h-7 px-2 text-xs font-normal text-muted-foreground"
              onClick={() => updateFilters(EMPTY_FILTERS)}
            >
              Clear
            </Button>
          )}
        </div>

        {filterChips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-b px-3 py-2">
            {filterChips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                aria-label={`Remove filter ${chip.label}`}
                className="inline-flex h-6 max-w-64 cursor-pointer items-center gap-1 rounded-full border bg-muted/50 px-2 text-xs hover:bg-accent"
                onClick={chip.onRemove}
              >
                <span className="truncate" title={chip.label}>
                  {chip.label}
                </span>
                <XIcon className="size-3 shrink-0 text-muted-foreground" />
              </button>
            ))}
          </div>
        )}

        <div
          ref={listRef}
          className="max-h-[min(48vh,420px)] min-h-0 overflow-y-auto overscroll-contain p-1.5"
        >
          {results.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
              <p className="text-sm font-medium">
                {books.length === 0 ? 'No books yet' : 'No matches'}
              </p>
              <p className="max-w-xs text-xs text-muted-foreground">
                {books.length === 0
                  ? 'Import books to search the library.'
                  : 'Try a different search or clear the active filters.'}
              </p>
              {hasActiveFilters(filters) && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => updateFilters(EMPTY_FILTERS)}
                >
                  Clear search and filters
                </Button>
              )}
            </div>
          ) : (
            results.map((book, index) => {
              const cover = coverUrl(book)
              const progress = progressMap.get(book.id)
              const status = statusOf(progress)
              const selected = index === activeIndex
              return (
                <button
                  key={book.id}
                  type="button"
                  data-index={index}
                  data-selected={selected ? 'true' : undefined}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-left outline-none transition-colors',
                    selected
                      ? 'bg-accent text-accent-foreground ring-1 ring-border'
                      : 'hover:bg-accent/50',
                  )}
                  onMouseEnter={() => setSelectedIndex(index)}
                  onClick={(event) =>
                    choose(book, event.metaKey || event.ctrlKey)
                  }
                >
                  <div className="aspect-[2/3] w-8 shrink-0 overflow-hidden rounded-sm border bg-muted">
                    {cover ? (
                      <img
                        src={cover}
                        alt=""
                        className="size-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <div className="flex size-full items-center justify-center text-muted-foreground">
                        <BookIcon className="size-3" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div
                      className="truncate text-sm font-medium"
                      title={book.title}
                    >
                      {book.title}
                    </div>
                    <div
                      className="truncate text-xs text-muted-foreground"
                      title={book.author ?? undefined}
                    >
                      {book.author ?? 'Unknown author'}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {status === 'in-progress' && progress && (
                      <span className="text-xs text-primary tabular-nums">
                        {progress.percent}%
                      </span>
                    )}
                    {status === 'completed' && (
                      <span className="text-xs text-muted-foreground">Read</span>
                    )}
                    {isOnDevice(book) && (
                      <TabletIcon
                        className="size-3.5 text-muted-foreground"
                        aria-label="On device"
                      />
                    )}
                    <Badge variant="secondary" className="uppercase">
                      {book.format}
                    </Badge>
                  </div>
                </button>
              )
            })
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2 text-xs text-muted-foreground">
          <span>
            {results.length === books.length
              ? `${books.length} ${books.length === 1 ? 'book' : 'books'}`
              : `${results.length} of ${books.length} books`}
          </span>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="flex items-center gap-1">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              navigate
            </span>
            <span className="flex items-center gap-1">
              <Kbd>↵</Kbd>
              details
            </span>
            <span className="flex items-center gap-1">
              <Kbd>{IS_MAC ? '⌘↵' : 'Ctrl↵'}</Kbd>
              read
            </span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
