import { usePersistentState } from '@/hooks/use-persistent-state'

/**
 * How the reader shows the current position at the bottom of the page.
 * Shared by the EPUB and PDF readers and persisted under one key, so the
 * mode stays consistent when switching between books and formats.
 */
export type PageNumberMode = 'off' | 'hover' | 'always'

export const PAGE_NUMBER_MODES: PageNumberMode[] = ['off', 'hover', 'always']

export const PAGE_NUMBER_MODE_LABEL: Record<PageNumberMode, string> = {
  off: 'Off',
  hover: 'On hover',
  always: 'Always',
}

export function usePageNumberMode() {
  return usePersistentState<PageNumberMode>('billy.reader.pageNumbers', 'hover')
}
