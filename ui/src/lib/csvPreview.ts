export interface CsvPreviewData {
  headers: string[];
  rows: string[][];
  totalRows: number;
  phoneColumnIndex: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  invalidRowIndices: Set<number>;
}

const PHONE_HEADER_CANDIDATES = [
  'phone_number',
  'phonenumber',
  'phone',
  'mobile',
  'mobile_number',
  'contact_number',
  'contact',
  'tel',
  'telephone',
  'number',
];

function parseCsvMatrix(text: string): string[][] {
  const cleaned = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    const next = cleaned[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((v) => v.length > 0)) rows.push(row);
  }

  return rows;
}

function normalizePhone(raw: string): string {
  return raw.replace(/[\s\-().]/g, '');
}

function isLikelyPhone(raw: string): boolean {
  const normalized = normalizePhone(raw);
  if (!normalized) return false;
  const digits = normalized.replace(/^\+/, '');
  return /^\d{7,15}$/.test(digits);
}

export function parseCsvPreview(text: string): CsvPreviewData {
  const matrix = parseCsvMatrix(text);
  if (matrix.length === 0) {
    return {
      headers: [],
      rows: [],
      totalRows: 0,
      phoneColumnIndex: -1,
      validCount: 0,
      invalidCount: 0,
      duplicateCount: 0,
      invalidRowIndices: new Set(),
    };
  }

  const headers = matrix[0];
  const rawRows = matrix.slice(1);

  const normalizedHeaders = headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, '_'));
  let phoneColumnIndex = -1;
  for (const candidate of PHONE_HEADER_CANDIDATES) {
    const idx = normalizedHeaders.indexOf(candidate);
    if (idx !== -1) {
      phoneColumnIndex = idx;
      break;
    }
  }
  if (phoneColumnIndex === -1) {
    phoneColumnIndex = normalizedHeaders.findIndex((h) => h.includes('phone') || h.includes('mobile'));
  }

  let validCount = 0;
  let invalidCount = 0;
  let duplicateCount = 0;
  const seen = new Set<string>();
  const invalidRowIndices = new Set<number>();

  rawRows.forEach((r, idx) => {
    if (phoneColumnIndex === -1) return;
    const rawPhone = r[phoneColumnIndex] ?? '';
    if (!isLikelyPhone(rawPhone)) {
      invalidCount += 1;
      invalidRowIndices.add(idx);
      return;
    }
    const key = normalizePhone(rawPhone).replace(/^\+/, '');
    if (seen.has(key)) {
      duplicateCount += 1;
    } else {
      seen.add(key);
    }
    validCount += 1;
  });

  return {
    headers,
    rows: rawRows,
    totalRows: rawRows.length,
    phoneColumnIndex,
    validCount,
    invalidCount,
    duplicateCount,
    invalidRowIndices,
  };
}
