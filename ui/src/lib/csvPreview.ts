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

export function validatePhoneColumn(
  rawRows: string[][],
  phoneColumnIndex: number
): {
  validCount: number;
  invalidCount: number;
  missingPlusCount: number;
  duplicateCount: number;
  invalidRowIndices: Set<number>;
} {
  let validCount = 0;
  let invalidCount = 0;
  let missingPlusCount = 0;
  let duplicateCount = 0;
  const seen = new Set<string>();
  const invalidRowIndices = new Set<number>();

  if (phoneColumnIndex < 0) {
    return { validCount, invalidCount, missingPlusCount, duplicateCount, invalidRowIndices };
  }

  rawRows.forEach((r, idx) => {
    const rawPhone = (r[phoneColumnIndex] ?? '').trim();
    if (!isLikelyPhone(rawPhone)) {
      invalidCount += 1;
      invalidRowIndices.add(idx);
      return;
    }
    if (!rawPhone.startsWith('+')) {
      missingPlusCount += 1;
    }
    const key = normalizePhone(rawPhone).replace(/^\+/, '');
    if (seen.has(key)) {
      duplicateCount += 1;
    } else {
      seen.add(key);
    }
    validCount += 1;
  });

  return { validCount, invalidCount, missingPlusCount, duplicateCount, invalidRowIndices };
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Rewrite CSV headers & column selection according to explicit user mappings
 * (`targetFieldName -> sourceHeaderName`).
 */
export function buildMappedCsvText(
  rawText: string,
  mappings: Record<string, string>,
  keepUnmapped: boolean = true,
  countryCodePrefix: string = ''
): string {
  const matrix = parseCsvMatrix(rawText);
  if (matrix.length === 0) return rawText;

  const sourceHeaders = matrix[0];
  const sourceRows = matrix.slice(1);
  const headerIndexMap = new Map<string, number>();
  sourceHeaders.forEach((h, i) => {
    if (!headerIndexMap.has(h)) headerIndexMap.set(h, i);
  });

  const outputColumns: Array<{ outHeader: string; sourceIdx: number }> = [];
  const usedTargetNames = new Set<string>();
  const mappedSourceHeaders = new Set<string>();

  // 1. Mapped target fields (phone_number first if present)
  const orderedTargets = Object.keys(mappings).sort((a, b) =>
    a === 'phone_number' ? -1 : b === 'phone_number' ? 1 : 0
  );
  for (const target of orderedTargets) {
    const cleanTarget = target.trim().toLowerCase();
    const srcHeader = mappings[target];
    if (!cleanTarget || !srcHeader) continue;
    const srcIdx = headerIndexMap.get(srcHeader);
    if (srcIdx === undefined || usedTargetNames.has(cleanTarget)) continue;
    outputColumns.push({ outHeader: cleanTarget, sourceIdx: srcIdx });
    usedTargetNames.add(cleanTarget);
    mappedSourceHeaders.add(srcHeader);
  }

  // 2. Remaining unmapped columns (optional pass-through)
  if (keepUnmapped) {
    sourceHeaders.forEach((h, idx) => {
      const normalized = h.trim().toLowerCase();
      if (mappedSourceHeaders.has(h)) return;
      if (usedTargetNames.has(normalized)) return;
      outputColumns.push({ outHeader: h.trim(), sourceIdx: idx });
      usedTargetNames.add(normalized);
    });
  }

  const cleanPrefix = countryCodePrefix.trim();
  const lines: string[] = [
    outputColumns.map((c) => escapeCsvCell(c.outHeader)).join(','),
    ...sourceRows.map((row) =>
      outputColumns
        .map((c) => {
          let val = (row[c.sourceIdx] ?? '').trim();
          if (c.outHeader === 'phone_number' && val && !val.startsWith('+') && cleanPrefix) {
            const normalizedPrefix = cleanPrefix.startsWith('+') ? cleanPrefix : `+${cleanPrefix}`;
            val = `${normalizedPrefix}${val.replace(/^0+/, '')}`;
          }
          return escapeCsvCell(val);
        })
        .join(',')
    ),
  ];

  return lines.join('\n');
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
