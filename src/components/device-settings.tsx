import { useState } from 'react'
import { ChevronDownIcon, TabletIcon } from 'lucide-react'

import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { ReaderDevice } from '@/lib/api'
import {
  COVER_FIT_HINTS,
  COVER_FIT_LABELS,
  DEVICE_KINDS,
  DEVICE_KIND_LABELS,
  defaultSettings,
  screenLabel,
  settingsFor,
  targetFolderHint,
  type CoverFit,
  type CoverSizeMode,
  type DeviceSettings,
} from '@/lib/device-settings'
import { cn } from '@/lib/utils'

const COVER_SIZE_OPTIONS: { value: CoverSizeMode; label: string }[] = [
  { value: 'device', label: 'Screen' },
  { value: 'custom', label: 'Custom' },
  { value: 'none', label: 'Off' },
]

const FIT_OPTIONS: CoverFit[] = ['crop', 'stretch', 'fit']

/**
 * Per-family upload settings. Each reader family gets a card so the options
 * that only apply to it (KEPUB on Kobo) are the only ones shown, and a
 * freshly plugged-in device is already configured from its profile.
 */
export function DeviceSettingsSection({
  devices,
  saved,
  onChange,
}: {
  devices: ReaderDevice[]
  saved: Record<string, Partial<DeviceSettings>>
  onChange: (kind: string, next: DeviceSettings) => void
}) {
  // `undefined` means "not chosen yet": follow whichever device is connected,
  // so plugging a reader in and opening settings lands on its card.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined)
  const expanded = chosen === undefined ? (devices[0]?.kind ?? null) : chosen

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-xs font-medium text-muted-foreground">Devices</h2>
      <p className="text-xs text-muted-foreground">
        Applied when you send a book. Each reader starts from its own screen
        size, so these only need changing to override that.
      </p>

      <div className="flex flex-col gap-2">
        {DEVICE_KINDS.map((kind) => {
          const connected = devices.filter((device) => device.kind === kind)
          const settings = settingsFor(kind, saved)
          const open = expanded === kind
          return (
            <div key={kind} className="rounded-lg border">
              <button
                type="button"
                onClick={() => setChosen(open ? null : kind)}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm"
              >
                <TabletIcon className="size-4 shrink-0 text-muted-foreground" />
                <span className="font-medium">{DEVICE_KIND_LABELS[kind]}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {connected.length > 0
                    ? `Connected · ${screenLabel(connected[0]) ?? 'unknown size'}`
                    : describeDefaults(kind)}
                </span>
                <ChevronDownIcon
                  className={cn(
                    'ml-auto size-4 shrink-0 text-muted-foreground transition-transform',
                    open && 'rotate-180',
                  )}
                />
              </button>

              {open && (
                <div className="flex flex-col gap-3 border-t px-3 py-3">
                  <div className="flex flex-col gap-1.5">
                    <span className="text-sm">Cover size</span>
                    <ToggleGroup
                      variant="outline"
                      value={[settings.coverSize]}
                      onValueChange={(value) => {
                        const next = value[value.length - 1] as
                          | CoverSizeMode
                          | undefined
                        if (next) onChange(kind, { ...settings, coverSize: next })
                      }}
                    >
                      {COVER_SIZE_OPTIONS.map((option) => (
                        <ToggleGroupItem key={option.value} value={option.value}>
                          {option.label}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                    {settings.coverSize === 'custom' && (
                      <div className="flex items-center gap-2 pt-1">
                        <Input
                          type="number"
                          min={1}
                          aria-label="Cover width"
                          value={settings.coverWidth || ''}
                          onChange={(event) =>
                            onChange(kind, {
                              ...settings,
                              coverWidth: Number(event.target.value) || 0,
                            })
                          }
                          className="w-20"
                        />
                        <span className="text-xs text-muted-foreground">×</span>
                        <Input
                          type="number"
                          min={1}
                          aria-label="Cover height"
                          value={settings.coverHeight || ''}
                          onChange={(event) =>
                            onChange(kind, {
                              ...settings,
                              coverHeight: Number(event.target.value) || 0,
                            })
                          }
                          className="w-20"
                        />
                        <span className="text-xs text-muted-foreground">
                          pixels
                        </span>
                      </div>
                    )}
                  </div>

                  {settings.coverSize !== 'none' && (
                    <div className="flex flex-col gap-1.5">
                      <span className="text-sm">When the cover doesn't fit</span>
                      <ToggleGroup
                        variant="outline"
                        value={[settings.coverFit]}
                        onValueChange={(value) => {
                          const next = value[value.length - 1] as
                            | CoverFit
                            | undefined
                          if (next) onChange(kind, { ...settings, coverFit: next })
                        }}
                      >
                        {FIT_OPTIONS.map((fit) => (
                          <ToggleGroupItem key={fit} value={fit}>
                            {COVER_FIT_LABELS[fit]}
                          </ToggleGroupItem>
                        ))}
                      </ToggleGroup>
                      <span className="text-xs text-muted-foreground">
                        {COVER_FIT_HINTS[settings.coverFit]}
                      </span>
                    </div>
                  )}

                  {kind === 'kobo' && (
                    <label className="flex cursor-pointer items-center justify-between gap-2 text-sm">
                      <span className="flex flex-col">
                        Convert to KEPUB
                        <span className="text-xs font-normal text-muted-foreground">
                          Reading stats and faster pages on the device
                        </span>
                      </span>
                      <Switch
                        checked={settings.kepub}
                        onCheckedChange={(checked) =>
                          onChange(kind, { ...settings, kepub: checked })
                        }
                      />
                    </label>
                  )}

                  <div className="flex flex-col gap-1.5">
                    <span className="text-sm">Folder structure</span>
                    <ToggleGroup
                      variant="outline"
                      value={[settings.authorFolders ? 'authors' : 'root']}
                      onValueChange={(value) => {
                        const next = value[value.length - 1]
                        if (next) {
                          onChange(kind, {
                            ...settings,
                            authorFolders: next === 'authors',
                          })
                        }
                      }}
                    >
                      <ToggleGroupItem value="authors">
                        Author folders
                      </ToggleGroupItem>
                      <ToggleGroupItem value="flat">Flat</ToggleGroupItem>
                    </ToggleGroup>
                    <span
                      className={
                        kind === 'xteink' && settings.authorFolders
                          ? 'text-xs text-amber-600 dark:text-amber-500'
                          : 'text-xs text-muted-foreground'
                      }
                    >
                      {targetFolderHint(kind, settings.authorFolders)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

/** A one-line summary of a family's defaults, shown while it's collapsed. */
function describeDefaults(kind: string): string {
  const settings = defaultSettings(kind)
  const parts: string[] = []
  if (settings.coverSize === 'device') {
    parts.push(`cover ${settings.coverWidth} × ${settings.coverHeight}`)
  } else if (settings.coverSize === 'none') {
    parts.push('cover untouched')
  }
  if (settings.kepub) parts.push('KEPUB')
  parts.push(settings.authorFolders ? 'author folders' : 'flat')
  return parts.join(' · ')
}
