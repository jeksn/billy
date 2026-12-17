import { BookmarkIcon, PlusIcon, XIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import type { Bookmark } from '@/lib/api'

/**
 * Left-side bookmarks panel, styled like the TOC sidebar. `onAdd` bookmarks
 * the reader's current position; `onJump` navigates to a saved one.
 */
export function BookmarksPanel({
  bookmarks,
  currentCfi,
  addLabel,
  onAdd,
  onJump,
  onRemove,
}: {
  bookmarks: Bookmark[]
  /** Position CFI of the page currently shown, if known. */
  currentCfi: string | null
  /** Label for the add button, e.g. "Bookmark this page". */
  addLabel: string
  onAdd: () => void
  onJump: (cfi: string) => void
  onRemove: (cfi: string) => void
}) {
  const currentBookmarked =
    currentCfi !== null && bookmarks.some((b) => b.cfi === currentCfi)

  return (
    <nav className="absolute top-11 bottom-0 left-0 z-20 flex w-64 flex-col border-r bg-background/90 backdrop-blur">
      <div className="p-2">
        <Button
          variant="outline"
          size="sm"
          className="w-full justify-start"
          disabled={currentCfi === null || currentBookmarked}
          onClick={onAdd}
        >
          {currentBookmarked ? <BookmarkIcon /> : <PlusIcon />}
          {currentBookmarked ? 'Page bookmarked' : addLabel}
        </Button>
      </div>
      <div className="flex-1 overflow-y-auto px-2 pb-2">
        {bookmarks.length === 0 ? (
          <p className="px-2 py-1 text-xs text-muted-foreground">
            No bookmarks yet.
          </p>
        ) : (
          <ul className="flex flex-col">
            {bookmarks.map((bookmark) => (
              <li
                key={bookmark.cfi}
                className="group flex items-center gap-1 rounded hover:bg-accent"
              >
                <button
                  type="button"
                  className="flex-1 cursor-pointer truncate rounded px-2 py-1 text-left text-sm"
                  onClick={() => onJump(bookmark.cfi)}
                  title={bookmark.label}
                >
                  {bookmark.label}
                </button>
                <button
                  type="button"
                  aria-label={`Remove bookmark ${bookmark.label}`}
                  className="cursor-pointer rounded p-1 text-muted-foreground opacity-0 hover:text-foreground group-hover:opacity-100"
                  onClick={() => onRemove(bookmark.cfi)}
                >
                  <XIcon className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </nav>
  )
}
