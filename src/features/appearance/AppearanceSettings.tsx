import { Check, Moon, Sun } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import type { Appearance } from './appearance'
import { useAppearance } from './use-appearance'

const choices: Array<{
  value: Appearance
  label: string
  description: string
  icon: LucideIcon
}> = [
  {
    value: 'light',
    label: 'Light',
    description: 'A bright background with dark text.',
    icon: Sun,
  },
  {
    value: 'dark',
    label: 'Dark',
    description: 'A dark background with light text.',
    icon: Moon,
  },
]

export function AppearanceSettings() {
  const { appearance, setAppearance } = useAppearance()

  return (
    <Card className="border border-border shadow-sm">
      <CardHeader>
        <CardTitle className="text-base font-medium text-card-foreground">
          Appearance
        </CardTitle>
        <p id="appearance-help" className="text-sm text-muted-foreground">
          Choose how Kyumi looks in this browser. Your choice applies immediately.
        </p>
      </CardHeader>
      <CardContent>
        <fieldset aria-describedby="appearance-help">
          <legend className="sr-only">Choose appearance</legend>
          <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Appearance">
            {choices.map((choice) => {
              const Icon = choice.icon
              const selected = appearance === choice.value

              return (
                <label key={choice.value} className="relative cursor-pointer">
                  <input
                    type="radio"
                    name="appearance"
                    value={choice.value}
                    checked={selected}
                    onChange={() => setAppearance(choice.value)}
                    className="peer sr-only"
                  />
                  <span
                    className={cn(
                      'flex min-h-24 items-start gap-3 rounded-xl border bg-card p-4 text-left transition-colors',
                      'peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background',
                      selected
                        ? 'border-primary bg-accent text-accent-foreground'
                        : 'border-border text-card-foreground hover:bg-muted/50',
                    )}
                  >
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background">
                      <Icon className="size-4" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{choice.label}</span>
                      <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                        {choice.description}
                      </span>
                    </span>
                    <span
                      className={cn(
                        'flex size-5 shrink-0 items-center justify-center rounded-full border',
                        selected ? 'border-primary bg-primary text-primary-foreground' : 'border-border',
                      )}
                      aria-hidden="true"
                    >
                      {selected ? <Check className="size-3" /> : null}
                    </span>
                  </span>
                </label>
              )
            })}
          </div>
        </fieldset>
      </CardContent>
    </Card>
  )
}
