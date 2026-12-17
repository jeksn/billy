import { HashIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from 'cn'
import {
  PAGE_NUMBER_MODE_LABEL,
  PAGE_NUMBER_MODES,
  type PageNumberMode,
} from '@/hooks/use-page-number-mode'

/** Pointer distance from the bottom window edge that reveals the number. */
const HOVER_ZONE_PX = 72

/**
 * Bottom-center position pill. In `hover` mode it fades in when the pointer
 * nears the bottom edge of the window; the overlay never takes pointer
 * events, so it cannot flicker under the cursor or block page turns.
 */
export function PageNumberOverlay({
  mode,
  text,
}: {
  mode: PageNumberMode
  /** e.g. "Page 12 of 340"; null while no position is known yet. */
  text: string | null
}) {
  const [nearBottom, setNearBottom] = useState(false)

  useEffect(() => {
    if (mode !== 'hover') return
    const onMove = (event: MouseEvent) => {
      const near = event.clientY >= window.innerHeight - HOVER_ZONE_PX
      setNearBottom((current) => (current === near ? current : near))
    }
    const onLeave = () => setNearBottom(false)
    window.addEventListener('mousemove', onMove, { passive: true })
    document.addEventListener('mouseleave', onLeave)
    return () => {
      window.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseleave', onLeave)
    }
  }, [mode])

  const visible =
    text !== null && (mode === 'always' || (mode === 'hover' && nearBottom))

  return (
    <div
      aria-hidden={!visible}
      className={cn(
        'pointer-events-none fixed inset-x-0 bottom-3 z-20 flex justify-center transition-opacity duration-150',
        visible ? 'opacity-100' : 'opacity-0',
      )}
    >
      <span className="rounded-full bg-background/70 px-3 py-1 text-xs text-muted-foreground tabular-nums backdrop-blur">
        {text ?? ''}
      </span>
    </div>
  )
}

/**
 * Toolbar button opening a menu with the three modes, checkmark on the
 * active one — a cycle button hid the current state.
 */
export function PageNumberModeButton({
  mode,
  onChange,
}: {
  mode: PageNumberMode
  onChange: (mode: PageNumberMode) => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon-sm">
            <HashIcon />
            <span className="sr-only">
              Page numbers: {PAGE_NUMBER_MODE_LABEL[mode]}
            </span>
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={mode}
          onValueChange={(value) => onChange(value as PageNumberMode)}
        >
          {PAGE_NUMBER_MODES.map((value) => (
            <DropdownMenuRadioItem key={value} value={value}>
              {PAGE_NUMBER_MODE_LABEL[value]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
