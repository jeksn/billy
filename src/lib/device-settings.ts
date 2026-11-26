import type { ReaderDevice, SendOptions } from '@/lib/api'

/**
 * Per-device-family upload settings.
 *
 * Everything a reader needs is derived from its profile (screen size, whether
 * KEPUB applies), so a freshly plugged-in device is already configured
 * correctly. These settings only exist to override that.
 */

export type CoverFit = 'crop' | 'stretch' | 'fit'

/** "device" follows the reader's own screen size; "custom" pins a size. */
export type CoverSizeMode = 'device' | 'none' | 'custom'

export interface DeviceSettings {
  coverSize: CoverSizeMode
  /** Only used when coverSize is "custom". */
  coverWidth: number
  coverHeight: number
  coverFit: CoverFit
  kepub: boolean
  authorFolders: boolean
}

/** Device families billy knows how to configure, in menu order. */
export const DEVICE_KINDS = ['kobo', 'xteink', 'kindle', 'generic'] as const

export const DEVICE_KIND_LABELS: Record<string, string> = {
  kobo: 'Kobo',
  xteink: 'Xteink',
  kindle: 'Kindle',
  generic: 'Other e-readers',
}

export const COVER_FIT_LABELS: Record<CoverFit, string> = {
  crop: 'Fill',
  stretch: 'Stretch',
  fit: 'Fit',
}

export const COVER_FIT_HINTS: Record<CoverFit, string> = {
  crop: 'Fills the screen, trims the overflow',
  stretch: 'Fills the screen, distorts proportions',
  fit: 'Whole cover visible, blank bars',
}

/**
 * Defaults per family. Kobo gets KEPUB (reading stats, faster pages) and
 * author folders; Xteink opens plain EPUB and reads `Books/` flat, so no
 * conversion and no per-author subfolders.
 */
export function defaultSettings(kind: string): DeviceSettings {
  switch (kind) {
    case 'kobo':
      return {
        coverSize: 'device',
        coverWidth: 1072,
        coverHeight: 1448,
        coverFit: 'fit',
        kepub: true,
        authorFolders: true,
      }
    case 'xteink':
      return {
        coverSize: 'device',
        coverWidth: 480,
        coverHeight: 800,
        coverFit: 'fit',
        kepub: false,
        // The Xteink shelf only lists files sitting directly in `Books/`, so
        // author folders would hide the book instead of organising it.
        authorFolders: false,
      }
    case 'kindle':
      return {
        coverSize: 'device',
        coverWidth: 1236,
        coverHeight: 1648,
        coverFit: 'fit',
        kepub: false,
        authorFolders: false,
      }
    default:
      return {
        coverSize: 'none',
        coverWidth: 0,
        coverHeight: 0,
        coverFit: 'fit',
        kepub: false,
        authorFolders: true,
      }
  }
}

/** Saved overrides merged over the family defaults. */
export function settingsFor(
  kind: string,
  saved: Record<string, Partial<DeviceSettings>>,
): DeviceSettings {
  return { ...defaultSettings(kind), ...saved[kind] }
}

/**
 * Only the fields that differ from the family defaults.
 *
 * Storing the diff (not the whole settings object) keeps the defaults live:
 * a family whose default changes in a later version picks the change up
 * instead of keeping a copy of the old value in localStorage.
 */
export function overridesFor(
  kind: string,
  settings: DeviceSettings,
): Partial<DeviceSettings> {
  const base = defaultSettings(kind)
  const diff: Partial<DeviceSettings> = {}
  if (settings.coverSize !== base.coverSize) diff.coverSize = settings.coverSize
  if (settings.coverWidth !== base.coverWidth) {
    diff.coverWidth = settings.coverWidth
  }
  if (settings.coverHeight !== base.coverHeight) {
    diff.coverHeight = settings.coverHeight
  }
  if (settings.coverFit !== base.coverFit) diff.coverFit = settings.coverFit
  if (settings.kepub !== base.kepub) diff.kepub = settings.kepub
  if (settings.authorFolders !== base.authorFolders) {
    diff.authorFolders = settings.authorFolders
  }
  return diff
}

/** The cover size a send should use, or null to leave the cover alone. */
export function resolveCoverSize(
  settings: DeviceSettings,
  device: ReaderDevice,
): { width: number; height: number } | null {
  if (settings.coverSize === 'none') return null
  if (settings.coverSize === 'custom') {
    if (settings.coverWidth <= 0 || settings.coverHeight <= 0) return null
    return { width: settings.coverWidth, height: settings.coverHeight }
  }
  if (!device.coverWidth || !device.coverHeight) return null
  return { width: device.coverWidth, height: device.coverHeight }
}

/** Turn a device's settings into the options the backend expects. */
export function sendOptionsFor(
  settings: DeviceSettings,
  device: ReaderDevice,
): SendOptions {
  const cover = resolveCoverSize(settings, device)
  return {
    // KEPUB is a Kobo format; never convert for anything else.
    kepub: settings.kepub && device.kepub,
    authorFolders: settings.authorFolders,
    coverWidth: cover?.width ?? null,
    coverHeight: cover?.height ?? null,
    coverFit: settings.coverFit,
  }
}

/** "480 × 800" for a device, or null when its screen size is unknown. */
export function screenLabel(device: ReaderDevice): string | null {
  if (!device.coverWidth || !device.coverHeight) return null
  return `${device.coverWidth} × ${device.coverHeight}`
}

/** Where a family's books land by default, phrased for the settings sheet. */
export function targetFolderHint(kind: string, authorFolders: boolean): string {
  const base =
    kind === 'kindle'
      ? 'documents/'
      : kind === 'xteink'
        ? 'Books/'
        : 'the volume root'
  if (kind === 'xteink' && authorFolders) {
    return `One folder per author inside ${base} — the Xteink shelf only lists files directly in ${base}, so this hides books from it.`
  }
  return authorFolders
    ? `One folder per author inside ${base}.`
    : `Files are copied straight into ${base}.`
}
