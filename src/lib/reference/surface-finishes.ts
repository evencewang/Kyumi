export interface SurfaceFinishOption {
  id: string
  label: string
  category: 'spi' | 'ra' | 'coating'
  aliases: string[]
}

export const SURFACE_FINISHES: SurfaceFinishOption[] = [
  { id: 'spi-a2', label: 'SPI A-2 (Mirror Finish)', category: 'spi', aliases: ['spi a2', 'a-2'] },
  { id: 'spi-b1', label: 'SPI B-1 (Semi-Gloss)', category: 'spi', aliases: ['spi b1', 'b-1'] },
  { id: 'spi-c1', label: 'SPI C-1 (Matte)', category: 'spi', aliases: ['spi c1', 'c-1'] },
  { id: 'spi-d3', label: 'SPI D-3 (Textured)', category: 'spi', aliases: ['spi d3', 'd-3'] },
  { id: 'ra-0-8', label: 'Ra 0.8 μm (machined, fine)', category: 'ra', aliases: ['ra 0.8', '0.8 ra'] },
  { id: 'ra-1-6', label: 'Ra 1.6 μm (machined, standard)', category: 'ra', aliases: ['ra 1.6', '1.6 ra'] },
  { id: 'ra-3-2', label: 'Ra 3.2 μm (machined, rough)', category: 'ra', aliases: ['ra 3.2', '3.2 ra'] },
  { id: 'as-machined', label: 'As Machined', category: 'ra', aliases: ['as-machined', 'standard'] },
  { id: 'anodized-clear', label: 'Anodized - Clear (Type II)', category: 'coating', aliases: ['anodize', 'clear anodize'] },
  { id: 'anodized-black', label: 'Anodized - Black (Type II)', category: 'coating', aliases: ['black anodize'] },
  { id: 'powder-coat', label: 'Powder Coat', category: 'coating', aliases: ['powdercoat'] },
  { id: 'bead-blast', label: 'Bead Blast', category: 'coating', aliases: ['glass bead', 'sandblast'] },
]
