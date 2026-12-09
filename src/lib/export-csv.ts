import { saveBlobToDisk } from '@/lib/download-file'

export interface CsvColumn<Row> {
  header: string
  value: (row: Row) => string | number | null | undefined
}

const FORMULA_PREFIX_PATTERN = /^[=+\-@]/

function escapeCsvField(raw: string): string {
  return /[",\n\r]/.test(raw) ? `"${raw.replaceAll('"', '""')}"` : raw
}

function csvCellValue(value: string | number | null | undefined): string {
  if (value == null) return ''
  if (typeof value === 'string' && FORMULA_PREFIX_PATTERN.test(value)) return `'${value}`
  return String(value)
}

export function toCsv<Row>(rows: Row[], columns: Array<CsvColumn<Row>>): string {
  const lines = [columns.map((column) => escapeCsvField(column.header)).join(',')]
  for (const row of rows) {
    lines.push(
      columns
        .map((column) => {
          const value = column.value(row)
          return escapeCsvField(csvCellValue(value))
        })
        .join(','),
    )
  }
  return `${lines.join('\r\n')}\r\n`
}

export function downloadTextFile(fileName: string, mimeType: string, content: string): void {
  saveBlobToDisk(fileName, new Blob([content], { type: mimeType }))
}

export function csvDateStamp(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10)
}
