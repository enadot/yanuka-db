import { strFromU8, unzipSync } from 'fflate';

/** One worksheet as a header row and data rows, the shape the CSV import uses. */
export interface XlsxSheet {
  name: string;
  headers: string[];
  rows: string[][];
}

/**
 * Read every worksheet of an .xlsx file into plain text cells.
 *
 * Deliberately small: an .xlsx is a zip of XML parts, and the import only
 * needs cell text, so this reads the workbook, the shared strings and each
 * sheet with no formatting, formulas (their cached value is used) or styles.
 * Values are returned exactly as stored — a phone saved as text keeps its
 * leading zero. Fully empty rows are dropped; the first non-empty row is the
 * header row. Works the same in the browser and in Node, with no DOM.
 */
export function readXlsx(bytes: Uint8Array): XlsxSheet[] {
  const files = unzipSync(bytes);
  const text = (path: string): string | null => {
    const entry = files[path];
    return entry ? strFromU8(entry) : null;
  };

  const workbook = text('xl/workbook.xml');
  if (!workbook) {
    throw new Error('not an xlsx workbook');
  }

  const shared: string[] = [];
  const sharedXml = text('xl/sharedStrings.xml');
  if (sharedXml) {
    for (const item of sharedXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      shared.push(textRuns(item[1] ?? ''));
    }
  }

  const targets = new Map<string, string>();
  const rels = text('xl/_rels/workbook.xml.rels') ?? '';
  for (const rel of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const attrs = rel[1] ?? '';
    const id = attribute(attrs, 'Id');
    const target = attribute(attrs, 'Target');
    if (id && target) {
      const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
      targets.set(id, path);
    }
  }

  const sheets: XlsxSheet[] = [];
  for (const sheet of workbook.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const attrs = sheet[1] ?? '';
    const name = decodeXml(attribute(attrs, 'name') ?? '');
    const relId = attribute(attrs, 'r:id');
    const xml = relId ? text(targets.get(relId) ?? '') : null;
    if (!xml) continue;

    const grid: string[][] = [];
    for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = [];
      let next = 0;
      for (const cell of (row[1] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const cellAttrs = cell[1] ?? '';
        const body = cell[2] ?? '';
        const ref = attribute(cellAttrs, 'r');
        const column = ref ? columnIndex(ref) : next;
        next = column + 1;
        const type = attribute(cellAttrs, 't');
        let value = '';
        if (type === 'inlineStr') {
          value = textRuns(body);
        } else {
          const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
          if (raw !== undefined) {
            value = type === 's' ? (shared[Number(raw)] ?? '') : decodeXml(raw);
            if (type === 'b') value = value === '1' ? 'TRUE' : 'FALSE';
          }
        }
        cells[column] = value;
      }
      const filled = Array.from(cells, (value) => value ?? '');
      if (filled.some((value) => value.trim() !== '')) {
        grid.push(filled);
      }
    }

    const [headerRow, ...dataRows] = grid;
    if (!headerRow) {
      sheets.push({ name, headers: [], rows: [] });
      continue;
    }
    // Trailing header cells that are empty in every row carry nothing.
    let width = headerRow.length;
    for (const row of dataRows) width = Math.max(width, row.length);
    while (width > 0 && grid.every((row) => (row[width - 1] ?? '').trim() === '')) width -= 1;
    const pad = (row: string[]) => Array.from({ length: width }, (_, i) => (row[i] ?? '').trim());
    sheets.push({ name, headers: pad(headerRow), rows: dataRows.map(pad) });
  }
  return sheets;
}

function attribute(attrs: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\s)${escaped}="([^"]*)"`).exec(attrs)?.[1] ?? null;
}

/** The concatenated `<t>` runs of a rich or plain string, phonetic hints excluded. */
function textRuns(xml: string): string {
  const withoutPhonetics = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '';
  for (const run of withoutPhonetics.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>|<t\b[^>]*\/>/g)) {
    out += decodeXml(run[1] ?? '');
  }
  return out;
}

function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? 'A';
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

function decodeXml(value: string): string {
  return value
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#x([0-9A-Fa-f]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}
