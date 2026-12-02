import ExcelJS from 'exceljs';
import type { SheetSpec } from '../shared/exporter';

/** Build an .xlsx file: bold frozen header, autofilter, column widths, text cells for everything but real numbers. */
export async function buildXlsx(sheet: SheetSpec): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Auto-Next Dialer';
  wb.created = new Date();
  const ws = wb.addWorksheet(sheet.sheetName, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = sheet.columns.map((header, i) => ({ header, width: sheet.widths[i] || 16 }));
  ws.getRow(1).font = { bold: true };
  for (const row of sheet.rows) {
    const r = ws.addRow(row.map((v) => (typeof v === 'number' ? v : String(v ?? ''))));
    row.forEach((v, i) => {
      // Text format, so +359... or 00359... is never turned into a number.
      if (typeof v !== 'number') r.getCell(i + 1).numFmt = '@';
    });
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, sheet.rows.length + 1), column: sheet.columns.length } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const p2 = (n: number) => String(n).padStart(2, '0');

function cellText(value: ExcelJS.CellValue): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isInteger(value) ? value.toFixed(0) : String(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (value instanceof Date) {
    // Excel dates are read as UTC wall-clock time.
    return `${value.getUTCFullYear()}-${p2(value.getUTCMonth() + 1)}-${p2(value.getUTCDate())} ${p2(value.getUTCHours())}:${p2(value.getUTCMinutes())}`;
  }
  if (typeof value === 'object') {
    const v = value as unknown as Record<string, unknown>;
    if (Array.isArray(v.richText)) return (v.richText as { text: string }[]).map((t) => t.text).join('');
    if ('result' in v) return cellText(v.result as ExcelJS.CellValue); // formula
    if ('text' in v) return cellText(v.text as ExcelJS.CellValue); // hyperlink
    if ('error' in v) return '';
  }
  return String(value);
}

/** Read the first non-empty sheet of an .xlsx file as rows of trimmed text. */
export async function readXlsx(data: Buffer | ArrayBuffer): Promise<string[][]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data as ArrayBuffer);
  for (const ws of wb.worksheets) {
    const rows: string[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const out: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        out[col - 1] = cellText(cell.value).trim();
      });
      for (let i = 0; i < out.length; i++) if (out[i] === undefined) out[i] = '';
      if (out.some((c) => c !== '')) rows.push(out);
    });
    if (rows.length) return rows;
  }
  return [];
}
