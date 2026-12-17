import { Channel, convertFileSrc, invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'

import type { CoverFit } from '@/lib/device-settings'

export interface Book {
  id: string
  title: string
  author: string | null
  format: string
  cover: string | null
  path: string
  year: number | null
  fileSize: number
  importedAt: string
}

export interface AppStateSummary {
  libraryPath: string | null
  bookCount: number
  /** Path to ~/Calibre Library when one exists, for first-run migration. */
  calibreLibraryPath: string | null
}

export type ImportEvent =
  | { event: 'Progress'; data: { current: number; total: number; file: string } }
  | { event: 'Imported'; data: { book: Book } }
  | { event: 'Skipped'; data: { file: string; reason: string } }
  | { event: 'Failed'; data: { file: string; error: string } }
  | { event: 'Done'; data: { imported: number; skipped: number; failed: number } }

export async function getAppState(): Promise<AppStateSummary> {
  return invoke<AppStateSummary>('get_app_state')
}

export async function setLibrary(path: string): Promise<AppStateSummary> {
  return invoke<AppStateSummary>('set_library', { path })
}

export async function getBooks(): Promise<Book[]> {
  return invoke<Book[]>('get_books')
}

export async function importFiles(
  paths: string[],
  onEvent: (event: ImportEvent) => void,
): Promise<void> {
  const channel = new Channel<ImportEvent>()
  channel.onmessage = onEvent
  await invoke('import_files', { paths, onEvent: channel })
}

export async function importFolder(
  path: string,
  onEvent: (event: ImportEvent) => void,
): Promise<void> {
  const channel = new Channel<ImportEvent>()
  channel.onmessage = onEvent
  await invoke('import_folder', { path, onEvent: channel })
}

export async function importFromCalibre(
  path: string,
  onEvent: (event: ImportEvent) => void,
): Promise<void> {
  const channel = new Channel<ImportEvent>()
  channel.onmessage = onEvent
  await invoke('import_from_calibre', { path, onEvent: channel })
}

export async function pickFolder(title?: string): Promise<string | null> {
  const result = await open({
    directory: true,
    multiple: false,
    title,
  })
  return typeof result === 'string' ? result : null
}

export async function pickBookFiles(): Promise<string[]> {
  const result = await open({
    multiple: true,
    title: 'Select ebooks to import',
    filters: [{ name: 'Ebooks', extensions: ['epub', 'pdf'] }],
  })
  if (result === null) return []
  return Array.isArray(result) ? result : [result]
}

export function coverUrl(book: Book): string | null {
  return book.cover ? convertFileSrc(book.cover) : null
}

export async function deleteBook(id: string): Promise<void> {
  await invoke('delete_book', { id })
}

export async function openBook(path: string): Promise<void> {
  await invoke('open_book', { path })
}

/**
 * A book file as a `File`, fetched over the asset protocol.
 *
 * The file is not sent over the IPC bridge: a command that returns raw bytes is
 * evaluated into the webview as a JSON array of numbers on macOS, and a
 * `Channel` delivers its chunks after the command itself has already resolved,
 * so the reader was handed an empty file ("File not found"). The asset protocol
 * reads the file straight from disk — the library directory is already in its
 * scope for cover images — with no size limit and no ordering race.
 *
 * The result must be a `File` and not a `Blob`: foliate picks the book type
 * from the file name and MIME type, and dereferences `name` unconditionally.
 */
export async function readBookFile(path: string): Promise<File> {
  const response = await fetch(convertFileSrc(path))
  if (!response.ok) {
    throw new Error(`could not read the book (${response.status})`)
  }
  const name = path.split(/[\\/]/).pop() ?? 'book'
  const type = response.headers.get('content-type') ?? ''
  return new File([await response.blob()], name, { type })
}

/** Read a book file as raw bytes. */
export async function readBook(path: string): Promise<ArrayBuffer> {
  return await (await readBookFile(path)).arrayBuffer()
}

export interface Bookmark {
  bookId: string
  /** EPUB CFI, or `page:<n>` for PDFs. */
  cfi: string
  label: string
  createdAt: number
}

export async function getBookmarks(bookId: string): Promise<Bookmark[]> {
  return await invoke<Bookmark[]>('get_bookmarks', { bookId })
}

export async function saveBookmark(
  bookId: string,
  cfi: string,
  label: string,
): Promise<void> {
  await invoke('save_bookmark', { bookId, cfi, label, createdAt: Date.now() })
}

export async function deleteBookmark(bookId: string, cfi: string): Promise<void> {
  await invoke('delete_bookmark', { bookId, cfi })
}

export interface ReaderDevice {
  name: string
  path: string
  /** Device family: "kobo", "kindle", "xteink", or "generic". */
  kind: string
  label: string
  /** Native screen size, used as the default cover size on upload. */
  coverWidth: number | null
  coverHeight: number | null
  /** Whether KEPUB conversion applies to this family. */
  kepub: boolean
  /** Formats the reader can open. */
  formats: string[]
}

export async function getDevices(): Promise<ReaderDevice[]> {
  return invoke<ReaderDevice[]>('get_devices')
}

export interface SendOptions {
  kepub: boolean
  authorFolders: boolean
  /** Target cover size; null leaves the cover untouched. */
  coverWidth: number | null
  coverHeight: number | null
  coverFit: CoverFit
}

export interface SendResult {
  path: string
  /** Something worth telling the user about this send, if anything. */
  warning: string | null
}

export async function sendToDevice(
  bookId: string,
  devicePath: string,
  options: SendOptions,
): Promise<SendResult> {
  return invoke<SendResult>('send_to_device', {
    bookId,
    devicePath,
    options,
  })
}

export async function listDeviceBooks(devicePath: string): Promise<string[]> {
  return invoke<string[]>('list_device_books', { devicePath })
}

export async function ejectDevice(devicePath: string): Promise<void> {
  await invoke('eject_device', { devicePath })
}

export async function updateBookMetadata(
  id: string,
  title: string,
  author: string | null,
  year: number | null,
): Promise<Book> {
  return invoke<Book>('update_book_metadata', { id, title, author, year })
}
