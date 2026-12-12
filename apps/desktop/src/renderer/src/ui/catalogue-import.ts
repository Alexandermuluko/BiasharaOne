export type CatalogueImportSuggestion = {
  name: string;
  sku: string;
  price: string;
};

const nameHeaders = new Set(['name', 'product', 'product name', 'item', 'item name', 'description']);
const skuHeaders = new Set(['sku', 'code', 'item code', 'product code', 'barcode']);
const priceHeaders = new Set(['price', 'selling price', 'unit price', 'retail price', 'amount']);

function normalizeHeader(value: unknown): string {
  return String(value ?? '').trim().toLocaleLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
}

function parsePrice(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return String(value ?? '').trim().replace(/^(?:KES|KSH)\s*/i, '').replace(/,/g, '');
}

function suggestion(name: unknown, sku: unknown, price: unknown): CatalogueImportSuggestion | null {
  const cleanName = String(name ?? '').trim();
  const cleanPrice = parsePrice(price);
  if (!cleanName && !cleanPrice && !String(sku ?? '').trim()) return null;
  return { name: cleanName, sku: String(sku ?? '').trim(), price: cleanPrice };
}

export function suggestionsFromRows(rows: unknown[][]): CatalogueImportSuggestion[] {
  if (!rows.length) return [];
  const firstRow = rows[0] ?? [];
  const headers = firstRow.map(normalizeHeader);
  const nameIndex = headers.findIndex(header => nameHeaders.has(header));
  const skuIndex = headers.findIndex(header => skuHeaders.has(header));
  const priceIndex = headers.findIndex(header => priceHeaders.has(header));
  const hasHeader = nameIndex >= 0 || skuIndex >= 0 || priceIndex >= 0;
  const indexes = hasHeader
    ? { name: nameIndex, sku: skuIndex, price: priceIndex }
    : firstRow.length >= 3
      ? { name: 0, sku: 1, price: 2 }
      : { name: 0, sku: -1, price: 1 };
  const dataRows = hasHeader ? rows.slice(1) : rows;
  return dataRows
    .map(row => suggestion(
      indexes.name >= 0 ? row[indexes.name] : '',
      indexes.sku >= 0 ? row[indexes.sku] : '',
      indexes.price >= 0 ? row[indexes.price] : ''
    ))
    .filter((row): row is CatalogueImportSuggestion => row !== null);
}

function parseDelimitedLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line.charAt(index);
    if (character === '"' && line.charAt(index + 1) === '"' && quoted) {
      cell += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === delimiter && !quoted) {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += character;
    }
  }
  cells.push(cell.trim());
  return cells;
}

export function suggestionsFromDelimitedText(text: string): CatalogueImportSuggestion[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim().length > 0);
  if (!lines.length) return [];
  const firstLine = lines[0] ?? '';
  const commaCount = (firstLine.match(/,/g) ?? []).length;
  const tabCount = (firstLine.match(/\t/g) ?? []).length;
  const delimiter = tabCount > commaCount ? '\t' : ',';
  return suggestionsFromRows(lines.map(line => parseDelimitedLine(line, delimiter)));
}

export function suggestionsFromRecognizedText(text: string): CatalogueImportSuggestion[] {
  return text.split(/\r?\n/)
    .map(line => {
      const cleanLine = line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim();
      const match = cleanLine.match(/^(.*?)\s+(?:(?:KES|KSH)\s*)?([\d,]+(?:\.\d{1,2})?)\s*$/i);
      return match ? suggestion(match[1], '', match[2]) : null;
    })
    .filter((row): row is CatalogueImportSuggestion => row !== null);
}
