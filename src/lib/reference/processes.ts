export interface ProcessOption {
  id: string
  label: string
  category: 'subtractive' | 'molding' | 'forming' | 'additive'
  aliases: string[]
}

export const PROCESSES: ProcessOption[] = [
  { id: 'cnc-milling', label: 'CNC Milling', category: 'subtractive', aliases: ['milling', '3-axis', '5-axis'] },
  { id: 'cnc-turning', label: 'CNC Turning', category: 'subtractive', aliases: ['turning', 'lathe'] },
  { id: 'injection-molding', label: 'Injection Molding', category: 'molding', aliases: ['plastic molding', 'im'] },
  { id: 'die-casting', label: 'Die Casting', category: 'molding', aliases: ['hpdc', 'pressure die'] },
  { id: 'investment-casting', label: 'Investment Casting', category: 'molding', aliases: ['lost wax'] },
  { id: 'sheet-metal', label: 'Sheet Metal Fabrication', category: 'forming', aliases: ['sheet metal', 'bending', 'stamping'] },
  { id: 'extrusion', label: 'Extrusion', category: 'forming', aliases: ['aluminum extrusion'] },
  { id: 'sla', label: '3D Print - SLA', category: 'additive', aliases: ['stereolithography', 'resin'] },
  { id: 'sls', label: '3D Print - SLS', category: 'additive', aliases: ['selective laser sintering'] },
  { id: 'fdm', label: '3D Print - FDM', category: 'additive', aliases: ['fused deposition'] },
  { id: 'dmls', label: '3D Print - DMLS (Metal)', category: 'additive', aliases: ['direct metal laser sintering', 'metal 3d print'] },
]
