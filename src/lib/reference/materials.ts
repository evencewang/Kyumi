export interface MaterialOption {
  id: string
  label: string
  category: 'metal' | 'plastic'
  standard: string
  aliases: string[]
}

export const MATERIALS: MaterialOption[] = [
  { id: 'al-6061-t6', label: 'Aluminum 6061-T6', category: 'metal', standard: 'AISI / UNS A96061', aliases: ['6061', 'al 6061', 'aluminum 6061'] },
  { id: 'al-7075-t6', label: 'Aluminum 7075-T6', category: 'metal', standard: 'AISI / UNS A97075', aliases: ['7075', 'al 7075', 'aluminum 7075'] },
  { id: 'steel-1018', label: 'Steel AISI 1018', category: 'metal', standard: 'AISI 1018 / UNS G10180', aliases: ['1018', 'low carbon steel'] },
  { id: 'steel-4140', label: 'Steel AISI 4140', category: 'metal', standard: 'AISI 4140 / UNS G41400', aliases: ['4140', 'chromoly'] },
  { id: 'ss-304', label: 'Stainless Steel 304', category: 'metal', standard: 'AISI 304 / UNS S30400', aliases: ['304', '304 ss', 'ss304'] },
  { id: 'ss-316', label: 'Stainless Steel 316', category: 'metal', standard: 'AISI 316 / UNS S31600', aliases: ['316', '316 ss', 'ss316'] },
  { id: 'brass-c360', label: 'Brass C360', category: 'metal', standard: 'UNS C36000', aliases: ['c360', 'free-cutting brass'] },
  { id: 'titanium-grade-5', label: 'Titanium Grade 5 (Ti-6Al-4V)', category: 'metal', standard: 'ASTM B348 / UNS R56400', aliases: ['ti-6al-4v', 'grade 5 ti', 'titanium 6-4'] },
  { id: 'pa66-gf30', label: 'PA66-GF30 (Glass-Filled Nylon)', category: 'plastic', standard: 'ISO 1043 PA66-GF30', aliases: ['nylon 66 gf30', 'pa6.6 gf30'] },
  { id: 'abs', label: 'ABS', category: 'plastic', standard: 'ISO 1043 ABS', aliases: ['acrylonitrile butadiene styrene'] },
  { id: 'pc', label: 'Polycarbonate (PC)', category: 'plastic', standard: 'ISO 1043 PC', aliases: ['polycarbonate'] },
  { id: 'pom', label: 'POM (Acetal / Delrin)', category: 'plastic', standard: 'ISO 1043 POM', aliases: ['acetal', 'delrin'] },
  { id: 'peek', label: 'PEEK', category: 'plastic', standard: 'ISO 1043 PEEK', aliases: ['polyether ether ketone'] },
]
