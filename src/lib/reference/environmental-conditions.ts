export interface EnvironmentalChip {
  id: string
  label: string
  category: 'temperature' | 'ingress' | 'chemical' | 'mechanical'
}

export const ENVIRONMENTAL_CHIPS: EnvironmentalChip[] = [
  { id: 'temp-indoor', label: 'Indoor / Office (0–40°C)', category: 'temperature' },
  { id: 'temp-outdoor', label: 'Outdoor (-20°C to +60°C)', category: 'temperature' },
  { id: 'temp-automotive', label: 'Automotive (-40°C to +85°C)', category: 'temperature' },
  { id: 'temp-industrial', label: 'Industrial (-40°C to +125°C)', category: 'temperature' },
  { id: 'ip54', label: 'IP54 (dust + splash)', category: 'ingress' },
  { id: 'ip65', label: 'IP65 (dust-tight + jets)', category: 'ingress' },
  { id: 'ip67', label: 'IP67 (submersible 1m)', category: 'ingress' },
  { id: 'ip68', label: 'IP68 (continuous submersion)', category: 'ingress' },
  { id: 'humidity-high', label: 'High humidity (>85% RH)', category: 'chemical' },
  { id: 'salt-spray', label: 'Salt spray / marine', category: 'chemical' },
  { id: 'uv-exposure', label: 'UV exposure', category: 'chemical' },
  { id: 'vibration', label: 'Vibration / shock', category: 'mechanical' },
]
