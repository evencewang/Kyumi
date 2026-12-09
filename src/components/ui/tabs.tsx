import { Tabs as TabsPrimitive } from '@base-ui/react/tabs'

import { cn } from '@/lib/utils'

function Tabs({ className, ...props }: TabsPrimitive.Root.Props) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      className={cn('flex', className)}
      {...props}
    />
  )
}

function TabsList({ className, ...props }: TabsPrimitive.List.Props) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn('flex', className)}
      {...props}
    />
  )
}

function TabsTab({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-tab"
      className={cn(
        // The design system's own focus ring (`k-focus-ring`), not a colour picked
        // here: the ring does not change when focus crosses into a list (R278).
        'outline-none k-focus-ring',
        className,
      )}
      {...props}
    />
  )
}

function TabsPanel({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-panel"
      className={cn(
        // The design system's own focus ring (`k-focus-ring`), not a colour picked
        // here: the ring does not change when focus crosses into a list (R278).
        'outline-none k-focus-ring',
        className,
      )}
      {...props}
    />
  )
}

export {
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
}
