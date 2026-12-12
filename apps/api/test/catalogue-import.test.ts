import { describe, expect, it } from 'vitest';
import {
  suggestionsFromDelimitedText,
  suggestionsFromRecognizedText,
  suggestionsFromRows
} from '../../desktop/src/renderer/src/ui/catalogue-import.js';

describe('catalogue import suggestions', () => {
  it('maps headers and preserves quoted commas in CSV product names', () => {
    expect(suggestionsFromDelimitedText('Product Name,SKU,Price\nTea,TEA-1,125.50\n"Maize, 2kg",MAIZE,250')).toEqual([
      { name: 'Tea', sku: 'TEA-1', price: '125.50' },
      { name: 'Maize, 2kg', sku: 'MAIZE', price: '250' }
    ]);
  });

  it('maps two-column spreadsheets to product name and price', () => {
    expect(suggestionsFromRows([['Tea', 125.5]])).toEqual([
      { name: 'Tea', sku: '', price: '125.5' }
    ]);
  });

  it('extracts reviewable name and price suggestions from OCR text', () => {
    expect(suggestionsFromRecognizedText('Milk KSh 65.00\nBread 80')).toEqual([
      { name: 'Milk', sku: '', price: '65.00' },
      { name: 'Bread', sku: '', price: '80' }
    ]);
  });

  it('keeps every product row from imports larger than 100 items', () => {
    const csv = [
      'Product Name,SKU,Price',
      ...Array.from({ length: 353 }, (_unused, index) => `Product ${index + 1},SKU-${index + 1},${index + 1}.00`)
    ].join('\n');

    const suggestions = suggestionsFromDelimitedText(csv);
    expect(suggestions).toHaveLength(353);
    expect(suggestions[0]).toEqual({ name: 'Product 1', sku: 'SKU-1', price: '1.00' });
    expect(suggestions[352]).toEqual({ name: 'Product 353', sku: 'SKU-353', price: '353.00' });
  });
});
