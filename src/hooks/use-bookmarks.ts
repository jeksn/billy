import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'

import {
  deleteBookmark,
  getBookmarks,
  saveBookmark,
  type Bookmark,
} from '@/lib/api'

/**
 * Bookmarks for one book, stored in billy.db so they travel with the
 * library like reading progress does.
 */
export function useBookmarks(bookId: string) {
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([])

  const refresh = useCallback(async () => {
    try {
      setBookmarks(await getBookmarks(bookId))
    } catch (error) {
      toast.error(`Could not load bookmarks: ${String(error)}`)
    }
  }, [bookId])

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const list = await getBookmarks(bookId)
        if (!cancelled) setBookmarks(list)
      } catch (error) {
        toast.error(`Could not load bookmarks: ${String(error)}`)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [bookId])

  const add = useCallback(
    async (cfi: string, label: string) => {
      try {
        await saveBookmark(bookId, cfi, label)
        await refresh()
      } catch (error) {
        toast.error(`Could not save the bookmark: ${String(error)}`)
      }
    },
    [bookId, refresh],
  )

  const remove = useCallback(
    async (cfi: string) => {
      try {
        await deleteBookmark(bookId, cfi)
        await refresh()
      } catch (error) {
        toast.error(`Could not remove the bookmark: ${String(error)}`)
      }
    },
    [bookId, refresh],
  )

  return { bookmarks, add, remove }
}
