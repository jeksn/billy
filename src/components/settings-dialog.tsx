import { useTheme } from 'next-themes'
import {
  BookOpenIcon,
  FolderOpenIcon,
  LayoutGridIcon,
  ListIcon,
  SettingsIcon,
} from 'lucide-react'

import { DeviceSettingsSection } from '@/components/device-settings'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { ReaderDevice } from '@/lib/api'
import type { DeviceSettings } from '@/lib/device-settings'

const THEME_OPTIONS = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const

const GRID_SIZE_OPTIONS = [
  { value: 'small', label: 'Small' },
  { value: 'medium', label: 'Medium' },
  { value: 'large', label: 'Large' },
] as const

const SORT_OPTIONS = [
  { value: 'author', label: 'Author' },
  { value: 'title', label: 'Title' },
  { value: 'recent', label: 'Recently imported' },
  { value: 'year', label: 'Year' },
] as const

export function SettingsDialog({
  open,
  onOpenChange,
  libraryPath,
  onChooseLibrary,
  onImportFromCalibre,
  viewMode,
  onViewModeChange,
  gridSize,
  onGridSizeChange,
  sortMode,
  onSortModeChange,
  hideRead,
  onHideReadChange,
  devices,
  deviceSettings,
  onDeviceSettingsChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  libraryPath: string | null
  onChooseLibrary: () => void
  onImportFromCalibre: () => void
  viewMode: 'grid' | 'list'
  onViewModeChange: (mode: 'grid' | 'list') => void
  gridSize: 'small' | 'medium' | 'large'
  onGridSizeChange: (size: 'small' | 'medium' | 'large') => void
  sortMode: 'author' | 'title' | 'recent' | 'year'
  onSortModeChange: (mode: 'author' | 'title' | 'recent' | 'year') => void
  hideRead: boolean
  onHideReadChange: (hide: boolean) => void
  devices: ReaderDevice[]
  deviceSettings: Record<string, Partial<DeviceSettings>>
  onDeviceSettingsChange: (kind: string, next: DeviceSettings) => void
}) {
  const { theme, setTheme } = useTheme()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="top-[12vh] flex max-h-[76vh] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogHeader className="border-b px-6 py-4 pr-10">
          <DialogTitle className="flex items-center gap-2">
            <SettingsIcon className="size-4" />
            Settings
          </DialogTitle>
          <DialogDescription>
            Appearance, layout, library, and device defaults.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-6 overflow-y-auto overscroll-none px-6 py-5">
          <section className="flex flex-col gap-2">
            <h2 className="text-xs font-medium text-muted-foreground">
              Appearance
            </h2>
            <ToggleGroup
              variant="outline"
              value={[theme ?? 'system']}
              onValueChange={(value) => {
                if (value.length > 0) {
                  setTheme(value[value.length - 1])
                }
              }}
            >
              {THEME_OPTIONS.map((option) => (
                <ToggleGroupItem key={option.value} value={option.value}>
                  {option.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </section>

          <Separator />

          <section className="flex flex-col gap-2">
            <h2 className="text-xs font-medium text-muted-foreground">
              Layout
            </h2>
            <ToggleGroup
              variant="outline"
              value={[viewMode]}
              onValueChange={(value) => {
                const next = value[value.length - 1]
                if (next === 'grid' || next === 'list') {
                  onViewModeChange(next)
                }
              }}
            >
              <ToggleGroupItem value="grid">
                <LayoutGridIcon />
                Grid
              </ToggleGroupItem>
              <ToggleGroupItem value="list">
                <ListIcon />
                List
              </ToggleGroupItem>
            </ToggleGroup>

            {viewMode === 'grid' && (
              <ToggleGroup
                variant="outline"
                value={[gridSize]}
                onValueChange={(value) => {
                  const next = value[value.length - 1]
                  if (
                    next === 'small' ||
                    next === 'medium' ||
                    next === 'large'
                  ) {
                    onGridSizeChange(next)
                  }
                }}
              >
                {GRID_SIZE_OPTIONS.map((option) => (
                  <ToggleGroupItem key={option.value} value={option.value}>
                    {option.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            )}
          </section>

          <Separator />

          <section className="flex flex-col gap-2">
            <h2 className="text-xs font-medium text-muted-foreground">
              Sort
            </h2>
            <ToggleGroup
              variant="outline"
              value={[sortMode]}
              onValueChange={(value) => {
                const next = value[value.length - 1]
                if (
                  next === 'author' ||
                  next === 'title' ||
                  next === 'recent' ||
                  next === 'year'
                ) {
                  onSortModeChange(next)
                }
              }}
            >
              {SORT_OPTIONS.map((option) => (
                <ToggleGroupItem key={option.value} value={option.value}>
                  {option.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </section>

          <Separator />

          <section className="flex flex-col gap-2">
            <h2 className="text-xs font-medium text-muted-foreground">
              Library
            </h2>
            <label className="flex cursor-pointer items-center justify-between gap-2 text-sm">
              Hide read books
              <Switch
                checked={hideRead}
                onCheckedChange={(checked) => onHideReadChange(checked)}
              />
            </label>
            <p className="break-all text-sm" title={libraryPath ?? undefined}>
              {libraryPath ?? 'No library selected'}
            </p>
            <Button variant="outline" onClick={onChooseLibrary}>
              <FolderOpenIcon data-icon="inline-start" />
              Change library folder...
            </Button>
          </section>

          <Separator />

          <DeviceSettingsSection
            devices={devices}
            saved={deviceSettings}
            onChange={onDeviceSettingsChange}
          />

          <Separator />

          <section className="flex flex-col gap-2">
            <h2 className="text-xs font-medium text-muted-foreground">
              Import
            </h2>
            <Button variant="outline" onClick={onImportFromCalibre}>
              <BookOpenIcon data-icon="inline-start" />
              Import from Calibre...
            </Button>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  )
}
