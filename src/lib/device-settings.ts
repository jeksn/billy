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
 * author folders; Xteink opens plain EPUB, so no conversion.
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
        authorFolders: true,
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
