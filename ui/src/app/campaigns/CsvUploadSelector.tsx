'use client';

import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  UploadCloud,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { getPresignedUploadUrlApiV1S3PresignedUploadUrlPost } from '@/client/sdk.gen';
import { Button } from '@/components/ui/button';
import {
  buildMappedCsvText,
  parseCsvPreview,
  validatePhoneColumn,
  type CsvPreviewData,
} from '@/lib/csvPreview';
import logger from '@/lib/logger';

interface CsvUploadSelectorProps {
  onFileUploaded: (fileKey: string, fileName: string) => void;
  selectedFileName?: string;
  agentVariables?: string[];
  hasSelectedAgent?: boolean;
}

interface ExtraColumnConfig {
  include: boolean;
  customName: string;
}

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB

function normalizeVarName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '_');
}

export default function CsvUploadSelector({
  onFileUploaded,
  selectedFileName,
  agentVariables = [],
  hasSelectedAgent = true,
}: CsvUploadSelectorProps) {
  const [uploading, setUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [preview, setPreview] = useState<CsvPreviewData | null>(null);
  const [pendingFileName, setPendingFileName] = useState<string>('');
  const [pendingCsvText, setPendingCsvText] = useState<string>('');
  const [isMappingStep, setIsMappingStep] = useState(false);

  // Target-first manual assignments:
  // - phoneSourceHeader: which CSV column fills `phone_number`
  // - variableMappings: agentVarName -> CSV column header (same CSV column can fill multiple targets)
  // - extraConfig: per-CSV-column include/skip & optional rename for unmapped context columns
  const [phoneSourceHeader, setPhoneSourceHeader] = useState<string>('');
  const [variableMappings, setVariableMappings] = useState<Record<string, string>>({});
  const [includeExtraColumns, setIncludeExtraColumns] = useState<boolean>(true);
  const [extraConfig, setExtraConfig] = useState<Record<string, ExtraColumnConfig>>({});
  const [showExtraColumns, setShowExtraColumns] = useState(false);
  const [showOutputPreview, setShowOutputPreview] = useState(false);
  const [countryCodePrefix, setCountryCodePrefix] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Deduplicate agent variables and exclude `phone_number` (which has its own dedicated Required row)
  const cleanAgentVariables = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const raw of agentVariables) {
      const clean = normalizeVarName(raw);
      if (!clean || clean === 'phone_number' || seen.has(clean)) continue;
      seen.add(clean);
      list.push(clean);
    }
    return list;
  }, [agentVariables]);

  const processFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.csv')) {
      toast.error('Please select a CSV file');
      return;
    }

    if (file.size > MAX_FILE_SIZE) {
      toast.error('File size must be less than 10MB');
      return;
    }

    setUploading(true);
    try {
      const csvText = await file.text();
      const parsed = parseCsvPreview(csvText);

      if (parsed.headers.length === 0) {
        toast.error('CSV file appears to be empty or has no header row');
        return;
      }

      const initialExtra: Record<string, ExtraColumnConfig> = {};
      parsed.headers.forEach((h) => {
        initialExtra[h] = { include: true, customName: '' };
      });

      const detectedPhoneHeader =
        parsed.phoneColumnIndex !== -1 ? (parsed.headers[parsed.phoneColumnIndex] ?? '') : '';

      const autoVarMappings: Record<string, string> = {};
      const headerByNorm = new Map<string, string>();
      parsed.headers.forEach((h) => {
        const norm = normalizeVarName(h);
        if (norm && !headerByNorm.has(norm)) headerByNorm.set(norm, h);
      });
      for (const v of cleanAgentVariables) {
        const match = headerByNorm.get(v);
        if (match) autoVarMappings[v] = match;
      }

      logger.info('Requesting presigned upload URL for:', file.name);
      const { data: presignedData, error } = await getPresignedUploadUrlApiV1S3PresignedUploadUrlPost({
        body: {
          file_name: file.name,
          file_size: file.size,
          content_type: 'text/csv',
        },
      });

      if (error || !presignedData) {
        throw new Error('Failed to get upload URL');
      }

      const uploadResponse = await fetch(presignedData.upload_url, {
        method: 'PUT',
        body: file,
        headers: {
          'Content-Type': 'text/csv',
        },
      });

      if (!uploadResponse.ok) {
        throw new Error('Failed to upload file to storage');
      }

      logger.info('File uploaded successfully, file_key:', presignedData.file_key);
      setPendingFileName(file.name);
      setPendingCsvText(csvText);
      setPreview(parsed);
      setPhoneSourceHeader(detectedPhoneHeader);
      setVariableMappings(autoVarMappings);
      setIncludeExtraColumns(true);
      setExtraConfig(initialExtra);
      setShowExtraColumns(false);
      setShowOutputPreview(false);
      setCountryCodePrefix('');
      setIsMappingStep(false);
      onFileUploaded(presignedData.file_key, file.name);
      toast.success(`Uploaded ${file.name}`);
    } catch (error) {
      logger.error('Error uploading CSV:', error);
      toast.error(error instanceof Error ? error.message : 'Failed to upload CSV file');
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  // Sample values helper for dropdown options: "Phone number (e.g. 917850533158)"
  const headerSamples = useMemo(() => {
    const map = new Map<string, string>();
    if (!preview) return map;
    preview.headers.forEach((h, idx) => {
      const samples = preview.rows
        .slice(0, 2)
        .map((r) => (r[idx] ?? '').trim())
        .filter(Boolean);
      map.set(h, samples.length > 0 ? samples.join(', ') : 'Empty');
    });
    return map;
  }, [preview]);

  // CSV columns that are not currently assigned to phone_number or any agent variable
  const usedSourceHeaders = useMemo(() => {
    const used = new Set<string>();
    if (phoneSourceHeader) used.add(phoneSourceHeader);
    for (const v of cleanAgentVariables) {
      const src = variableMappings[v];
      if (src) used.add(src);
    }
    return used;
  }, [phoneSourceHeader, cleanAgentVariables, variableMappings]);

  const extraHeaders = useMemo(() => {
    if (!preview) return [];
    return preview.headers.filter((h) => !usedSourceHeaders.has(h));
  }, [preview, usedSourceHeaders]);

  const includedExtraCount = useMemo(() => {
    return extraHeaders.filter((h) => extraConfig[h]?.include !== false).length;
  }, [extraHeaders, extraConfig]);

  // Live phone validation on the selected phone_number column
  const mappedPhoneIndex = useMemo(() => {
    if (!preview || !phoneSourceHeader) return -1;
    return preview.headers.indexOf(phoneSourceHeader);
  }, [preview, phoneSourceHeader]);

  const livePhoneValidation = useMemo(() => {
    if (!preview || mappedPhoneIndex === -1) return null;
    return validatePhoneColumn(preview.rows, mappedPhoneIndex);
  }, [preview, mappedPhoneIndex]);

  // Build final targetFieldName -> sourceHeaderName dictionary + preview columns
  const { explicitMappings, previewColumns } = useMemo(() => {
    const mappings: Record<string, string> = {};
    const cols: Array<{ outHeader: string; sourceIdx: number; badge: 'phone' | 'var' | 'context' }> = [];
    const usedOut = new Set<string>();

    if (!preview) return { explicitMappings: mappings, previewColumns: cols };

    if (phoneSourceHeader) {
      const idx = preview.headers.indexOf(phoneSourceHeader);
      if (idx !== -1) {
        mappings.phone_number = phoneSourceHeader;
        cols.push({ outHeader: 'phone_number', sourceIdx: idx, badge: 'phone' });
      }
    }
    // Never let an unmapped extra column accidentally claim the reserved `phone_number` field
    usedOut.add('phone_number');

    for (const varName of cleanAgentVariables) {
      const src = variableMappings[varName];
      if (!src) continue;
      const idx = preview.headers.indexOf(src);
      if (idx === -1 || usedOut.has(varName)) continue;
      mappings[varName] = src;
      cols.push({ outHeader: varName, sourceIdx: idx, badge: 'var' });
      usedOut.add(varName);
    }

    if (includeExtraColumns) {
      for (const h of extraHeaders) {
        const cfg = extraConfig[h];
        if (cfg && !cfg.include) continue;
        const rawNorm = normalizeVarName(cfg?.customName || h);
        const outName = rawNorm === 'phone_number' ? 'csv_phone_number' : rawNorm;
        if (!outName || usedOut.has(outName)) continue;
        const idx = preview.headers.indexOf(h);
        if (idx === -1) continue;
        mappings[outName] = h;
        cols.push({ outHeader: outName, sourceIdx: idx, badge: 'context' });
        usedOut.add(outName);
      }
    }

    return { explicitMappings: mappings, previewColumns: cols };
  }, [preview, phoneSourceHeader, cleanAgentVariables, variableMappings, includeExtraColumns, extraHeaders, extraConfig]);

  const handleToggleAllExtra = (includeAll: boolean) => {
    setExtraConfig((prev) => {
      const next = { ...prev };
      for (const h of extraHeaders) {
        next[h] = { ...(next[h] ?? { customName: '' }), include: includeAll };
      }
      return next;
    });
  };

  const handleConfirmAndUpload = async () => {
    if (!pendingCsvText || !pendingFileName || !preview) return;
    if (!phoneSourceHeader) {
      toast.error('Please select which CSV column is phone_number');
      return;
    }
    if ((livePhoneValidation?.missingPlusCount ?? 0) > 0 && !countryCodePrefix.trim()) {
      toast.error('Please select a country code prefix for numbers missing "+"');
      return;
    }

    setUploading(true);
    try {
      const mappedCsvText = buildMappedCsvText(
        pendingCsvText,
        explicitMappings,
        false,
        countryCodePrefix
      );
      const mappedBlob = new Blob([mappedCsvText], { type: 'text/csv;charset=utf-8' });
      const uploadFileName = pendingFileName.endsWith('.csv')
        ? pendingFileName
        : `${pendingFileName}.csv`;

      const presignedResponse = await getPresignedUploadUrlApiV1S3PresignedUploadUrlPost({
        body: {
          file_name: uploadFileName,
          file_size: mappedBlob.size,
          content_type: 'text/csv',
        },
      });

      if (presignedResponse.error || !presignedResponse.data) {
        throw new Error('Failed to get upload URL');
      }

      const { upload_url, file_key } = presignedResponse.data;

      const uploadResponse = await fetch(upload_url, {
        method: 'PUT',
        body: mappedBlob,
        headers: {
          'Content-Type': 'text/csv',
        },
      });

      if (!uploadResponse.ok) {
        throw new Error('Failed to upload file to S3');
      }

      onFileUploaded(file_key, uploadFileName);
      setIsMappingStep(false);
      toast.success('CSV mapped & uploaded successfully');
    } catch (error) {
      logger.error('Error uploading mapped CSV:', error);
      toast.error('Failed to upload CSV file');
    } finally {
      setUploading(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processFile(file);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) processFile(file);
  };

  const handleClick = () => {
    fileInputRef.current?.click();
  };

  const formatCellPreview = (raw: string, isPhoneCol: boolean) => {
    const trimmed = raw.trim();
    if (!isPhoneCol || !trimmed || trimmed.startsWith('+') || !countryCodePrefix.trim()) {
      return trimmed;
    }
    const prefix = countryCodePrefix.trim().startsWith('+')
      ? countryCodePrefix.trim()
      : `+${countryCodePrefix.trim()}`;
    return `${prefix}${trimmed.replace(/^0+/, '')}`;
  };

  const canConfirm =
    !!phoneSourceHeader &&
    ((livePhoneValidation?.missingPlusCount ?? 0) === 0 || !!countryCodePrefix.trim()) &&
    (livePhoneValidation?.validCount ?? 0) > 0;

  return (
    <div className="space-y-3">
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* Step 1: Dropzone (when no file selected yet or uploading a replacement) */}
      {(!selectedFileName || uploading) && !isMappingStep && (
        <div
          onClick={() => !uploading && handleClick()}
          onDragOver={(e) => {
            if (!uploading) handleDragOver(e);
          }}
          onDragLeave={handleDragLeave}
          onDrop={(e) => {
            if (!uploading) handleDrop(e);
          }}
          className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
            uploading
              ? 'border-border bg-muted/20 opacity-70 cursor-not-allowed'
              : isDragging
                ? 'border-orange-500 bg-orange-500/5 cursor-pointer'
                : 'border-border hover:border-orange-500/40 hover:bg-muted/30 cursor-pointer'
          }`}
        >
          {uploading ? (
            <div className="flex flex-col items-center gap-2">
              <Loader2 className="h-6 w-6 animate-spin text-orange-500" />
              <p className="text-xs font-medium text-foreground">Uploading CSV...</p>
            </div>
          ) : (
            <>
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-orange-500/10 text-orange-500 mb-3">
                <UploadCloud className="h-5 w-5" />
              </div>
              <p className="text-sm font-medium text-foreground">
                Drop your CSV file here, or <span className="text-orange-500">browse</span>
              </p>
              <p className="text-xs text-muted-foreground mt-1">
                Must include a <span className="font-mono text-foreground/80">phone_number</span> column (max 10MB) — or remap columns after upload
              </p>
            </>
          )}
        </div>
      )}

      {/* Step 2: Uploaded Summary Card + Direct Preview (default, no forced mapping) */}
      {selectedFileName && !uploading && !isMappingStep && (
        <div className="space-y-3">
          <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.04] p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-500">
                  <CheckCircle2 className="h-4.5 w-4.5" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground truncate">{selectedFileName}</p>
                  <p className="text-xs text-muted-foreground">
                    {preview
                      ? `${preview.totalRows.toLocaleString()} rows ready`
                      : 'Ready for campaign'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {preview && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setIsMappingStep(true)}
                    className="h-8 gap-1.5 text-xs cursor-pointer"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    Map Columns
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleClick}
                  className="h-8 gap-1.5 text-xs cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Replace
                </Button>
              </div>
            </div>
          </div>

          {preview && preview.headers.length > 0 && (
            <div className="rounded-lg border border-border bg-card overflow-hidden">
              <div className="px-3 py-2 border-b border-border bg-muted/20 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-2">
                  {preview.phoneColumnIndex === -1 ? (
                    <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-medium">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      No <code className="font-mono">phone_number</code> column detected — click Map Columns if needed
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {preview.validCount.toLocaleString()} valid numbers
                    </span>
                  )}
                  {preview.invalidRowIndices.size > 0 && (
                    <span className="text-rose-600 dark:text-rose-400 font-medium">
                      · {preview.invalidRowIndices.size} invalid
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {preview.headers.slice(0, 6).map((h, idx) => (
                    <span
                      key={`${h}-${idx}`}
                      className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                    >
                      {`{{${h}}}`}
                    </span>
                  ))}
                  {preview.headers.length > 6 && (
                    <span className="text-[10px] text-muted-foreground px-1">
                      +{preview.headers.length - 6} more
                    </span>
                  )}
                </div>
              </div>

              <div className="max-h-52 overflow-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-muted/80 backdrop-blur-xs border-b border-border">
                    <tr>
                      <th className="py-1.5 px-3 text-[10px] font-medium text-muted-foreground w-10">#</th>
                      {preview.headers.map((h, idx) => (
                        <th key={`${h}-${idx}`} className="py-1.5 px-3 text-[11px] font-medium text-muted-foreground whitespace-nowrap">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {preview.rows.slice(0, 8).map((row, rowIdx) => {
                      const isInvalid = preview.invalidRowIndices.has(rowIdx);
                      return (
                        <tr
                          key={rowIdx}
                          className={isInvalid ? 'bg-rose-500/5' : 'hover:bg-muted/20'}
                        >
                          <td className="py-1.5 px-3 text-[11px] text-muted-foreground tabular-nums">
                            {rowIdx + 1}
                          </td>
                          {preview.headers.map((_, colIdx) => (
                            <td
                              key={colIdx}
                              className={`py-1.5 px-3 whitespace-nowrap max-w-[180px] truncate ${
                                isInvalid && colIdx === preview.phoneColumnIndex
                                  ? 'text-rose-600 dark:text-rose-400 font-medium'
                                  : 'text-foreground'
                              }`}
                            >
                              {row[colIdx] || <span className="text-muted-foreground/50">—</span>}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {preview.totalRows > 8 && (
                <div className="px-3 py-1.5 border-t border-border bg-muted/15 text-[11px] text-muted-foreground">
                  Showing first 8 of {preview.totalRows.toLocaleString()} rows
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Step 3: Target-First CSV Mapping Studio */}
      {isMappingStep && preview && (
        <div className="rounded-xl border border-border bg-card overflow-hidden">
          {/* Header */}
          <div className="px-4 py-3 border-b border-border bg-muted/25 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-orange-500/10 text-orange-500">
                <FileSpreadsheet className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground truncate">
                  Map Columns — {pendingFileName}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {preview.totalRows.toLocaleString()} contacts · {preview.headers.length} CSV columns · Choose which column fills each Talkar field
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleClick}
              className="h-7 text-xs text-muted-foreground hover:text-foreground"
            >
              Change file
            </Button>
          </div>

          {/* Section 1: Required & Agent Fields (Always Visible) */}
          <div className="divide-y divide-border/70">
            {/* Required: phone_number */}
            <div className="px-4 py-3.5 space-y-2.5 bg-orange-500/[0.02]">
              <div className="grid grid-cols-1 md:grid-cols-[1fr_1.15fr] items-center gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <code className="text-xs font-mono font-semibold text-foreground">
                      phone_number
                    </code>
                    <span className="inline-flex items-center rounded-md border border-orange-500/30 bg-orange-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-orange-600 dark:text-orange-400">
                      Required
                    </span>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Phone number to dial for each contact
                  </p>
                </div>

                <div>
                  <select
                    value={phoneSourceHeader}
                    onChange={(e) => setPhoneSourceHeader(e.target.value)}
                    className={`h-9 w-full rounded-lg border px-3 text-xs bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-orange-500/30 cursor-pointer ${
                      phoneSourceHeader
                        ? 'border-emerald-500/50'
                        : 'border-orange-500/50'
                    }`}
                  >
                    <option value="">— Select CSV column —</option>
                    {preview.headers.map((h) => (
                      <option key={h} value={h}>
                        {h} (e.g. {headerSamples.get(h)})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Live Phone Validation & Country Code Helper */}
              {phoneSourceHeader && livePhoneValidation && (
                <div className="space-y-2 pt-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="inline-flex items-center rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-600 dark:text-emerald-400 tabular-nums">
                      {livePhoneValidation.validCount.toLocaleString()} valid numbers
                    </span>
                    {livePhoneValidation.missingPlusCount > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-medium text-amber-600 dark:text-amber-400 tabular-nums">
                        <AlertTriangle className="h-3 w-3" />
                        {livePhoneValidation.missingPlusCount.toLocaleString()} missing &quot;+&quot; country code
                      </span>
                    )}
                    {livePhoneValidation.invalidCount > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/25 bg-rose-500/10 px-2 py-0.5 font-medium text-rose-600 dark:text-rose-400 tabular-nums">
                        <AlertTriangle className="h-3 w-3" />
                        {livePhoneValidation.invalidCount.toLocaleString()} invalid/empty
                      </span>
                    )}
                    {livePhoneValidation.duplicateCount > 0 && (
                      <span className="inline-flex items-center rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 font-medium text-amber-600 dark:text-amber-400 tabular-nums">
                        {livePhoneValidation.duplicateCount.toLocaleString()} duplicates
                      </span>
                    )}
                  </div>

                  {livePhoneValidation.missingPlusCount > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px]">
                      <span className="text-amber-700 dark:text-amber-300">
                        Talkar requires numbers to start with <code className="font-mono font-semibold">+</code>. Prepend country code:
                      </span>
                      <select
                        value={countryCodePrefix}
                        onChange={(e) => setCountryCodePrefix(e.target.value)}
                        className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground cursor-pointer"
                      >
                        <option value="">Select country code...</option>
                        <option value="+91">+91 (India)</option>
                        <option value="+1">+1 (US / Canada)</option>
                        <option value="+44">+44 (UK)</option>
                        <option value="+971">+971 (UAE)</option>
                        <option value="+61">+61 (Australia)</option>
                        <option value="+65">+65 (Singapore)</option>
                      </select>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Agent Variables */}
            {cleanAgentVariables.length > 0 ? (
              cleanAgentVariables.map((varName) => {
                const selectedHeader = variableMappings[varName] ?? '';
                return (
                  <div
                    key={varName}
                    className="px-4 py-3 grid grid-cols-1 md:grid-cols-[1fr_1.15fr] items-center gap-3"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <code className="rounded bg-muted px-1.5 py-0.5 text-xs font-mono font-semibold text-foreground">
                          {`{{${varName}}}`}
                        </code>
                        <span className="inline-flex items-center rounded-md border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                          Optional
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Agent variable (optional — skip if not needed)
                      </p>
                    </div>

                    <div>
                      <select
                        value={selectedHeader}
                        onChange={(e) => {
                          const val = e.target.value;
                          setVariableMappings((prev) => ({ ...prev, [varName]: val }));
                        }}
                        className={`h-9 w-full rounded-lg border px-3 text-xs bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-orange-500/30 cursor-pointer ${
                          selectedHeader ? 'border-emerald-500/50' : 'border-border'
                        }`}
                      >
                        <option value="">— Skip / Not mapped —</option>
                        {preview.headers.map((h) => (
                          <option key={h} value={h}>
                            {h} (e.g. {headerSamples.get(h)})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                );
              })
            ) : !hasSelectedAgent ? (
              <div className="px-4 py-2.5 text-[11px] text-muted-foreground bg-muted/10">
                Select a <strong className="text-foreground font-medium">Voice Agent</strong> in Step 1 to see its <code className="font-mono">{`{{variables}}`}</code> (optional).
              </div>
            ) : null}
          </div>

          {/* Section 2: Extra Context Columns (Simple checkbox + optional Customize drawer) */}
          {extraHeaders.length > 0 && (
            <div className="border-t border-border">
              <div className="px-4 py-2.5 bg-muted/15 flex items-center justify-between gap-2 text-xs">
                <label className="flex items-center gap-2.5 cursor-pointer text-foreground">
                  <input
                    type="checkbox"
                    checked={includeExtraColumns}
                    onChange={(e) => setIncludeExtraColumns(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-border accent-orange-500 cursor-pointer"
                  />
                  <span>
                    Include {extraHeaders.length} other CSV {extraHeaders.length === 1 ? 'column' : 'columns'} as extra context
                  </span>
                </label>

                {includeExtraColumns && (
                  <button
                    type="button"
                    onClick={() => setShowExtraColumns((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    {showExtraColumns ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                    Customize ({includedExtraCount}/{extraHeaders.length})
                  </button>
                )}
              </div>

              {includeExtraColumns && showExtraColumns && (
                <div className="border-t border-border/70 bg-muted/5">
                  <div className="px-4 py-2 border-b border-border/60 flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>Extra columns are passed to the agent as context variables.</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleToggleAllExtra(true)}
                        className="text-foreground hover:underline cursor-pointer"
                      >
                        Include all
                      </button>
                      <span>·</span>
                      <button
                        type="button"
                        onClick={() => handleToggleAllExtra(false)}
                        className="text-foreground hover:underline cursor-pointer"
                      >
                        Skip all
                      </button>
                    </div>
                  </div>
                  <div className="max-h-56 overflow-y-auto divide-y divide-border/50">
                    {extraHeaders.map((h) => {
                      const cfg = extraConfig[h] ?? { include: true, customName: '' };
                      const rawNorm = normalizeVarName(h);
                      const normalized = rawNorm === 'phone_number' ? 'csv_phone_number' : rawNorm;
                      return (
                        <div
                          key={h}
                          className="px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                        >
                          <label className="flex items-center gap-2.5 cursor-pointer min-w-0">
                            <input
                              type="checkbox"
                              checked={cfg.include}
                              onChange={(e) =>
                                setExtraConfig((prev) => ({
                                  ...prev,
                                  [h]: { ...cfg, include: e.target.checked },
                                }))
                              }
                              className="h-3.5 w-3.5 rounded border-border accent-orange-500 cursor-pointer"
                            />
                            <span className="font-medium text-foreground truncate">{h}</span>
                            <span className="text-[11px] text-muted-foreground truncate">
                              ({headerSamples.get(h)})
                            </span>
                          </label>

                          {cfg.include ? (
                            <input
                              type="text"
                              value={cfg.customName}
                              onChange={(e) =>
                                setExtraConfig((prev) => ({
                                  ...prev,
                                  [h]: { ...cfg, customName: e.target.value },
                                }))
                              }
                              placeholder={`Keep as "${normalized}"`}
                              className="h-7 w-44 rounded-md border border-border bg-background px-2 text-[11px] font-mono text-foreground focus:outline-none focus:ring-1 focus:ring-orange-500"
                            />
                          ) : (
                            <span className="text-[11px] text-muted-foreground/70">Skipped</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Section 3: Collapsible Final CSV Output Preview */}
          {previewColumns.length > 0 && (
            <div className="border-t border-border">
              <button
                type="button"
                onClick={() => setShowOutputPreview((prev) => !prev)}
                className="w-full px-4 py-2 bg-muted/15 hover:bg-muted/30 transition-colors flex items-center justify-between text-[11px] text-muted-foreground cursor-pointer"
              >
                <span className="flex items-center gap-1.5 font-medium">
                  {showOutputPreview ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                  Output Preview (first 5 rows)
                </span>
                <span className="tabular-nums">{previewColumns.length} output columns</span>
              </button>

              {showOutputPreview && (
                <div className="max-h-44 overflow-auto border-t border-border/60">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 bg-card border-b border-border z-10">
                      <tr>
                        <th className="py-1.5 px-3 text-[11px] font-medium text-muted-foreground w-10">#</th>
                        {previewColumns.map((col) => (
                          <th
                            key={col.outHeader}
                            className={`py-1.5 px-3 text-[11px] font-mono font-semibold whitespace-nowrap ${
                              col.badge === 'phone'
                                ? 'text-orange-600 dark:text-orange-400'
                                : col.badge === 'var'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-foreground'
                            }`}
                          >
                            {col.outHeader}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50">
                      {preview.rows.slice(0, 5).map((row, rowIdx) => {
                        const isInvalidPhone =
                          livePhoneValidation?.invalidRowIndices.has(rowIdx) ?? false;
                        return (
                          <tr
                            key={rowIdx}
                            className={isInvalidPhone ? 'bg-rose-500/5' : 'hover:bg-muted/20'}
                          >
                            <td className="py-1.5 px-3 text-[11px] text-muted-foreground tabular-nums">
                              {rowIdx + 1}
                            </td>
                            {previewColumns.map((col) => {
                              const rawVal = row[col.sourceIdx] ?? '';
                              const displayVal = formatCellPreview(rawVal, col.badge === 'phone');
                              return (
                                <td
                                  key={col.outHeader}
                                  className={`py-1.5 px-3 text-xs whitespace-nowrap max-w-[180px] truncate ${
                                    col.badge === 'phone' && isInvalidPhone
                                      ? 'text-rose-500 font-medium'
                                      : 'text-foreground/90'
                                  }`}
                                >
                                  {displayVal || '—'}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Footer Action Bar */}
          <div className="px-4 py-3 border-t border-border bg-muted/25 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] text-muted-foreground">
              {!phoneSourceHeader ? (
                <span className="text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  Select a CSV column for <code className="font-mono font-semibold">phone_number</code> to continue.
                </span>
              ) : (livePhoneValidation?.missingPlusCount ?? 0) > 0 && !countryCodePrefix.trim() ? (
                <span className="text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  Select a country code prefix above so all phone numbers start with &quot;+&quot;.
                </span>
              ) : (
                <span>
                  Ready to upload <strong className="text-foreground">{preview.totalRows.toLocaleString()}</strong> contacts ({previewColumns.length} columns).
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {selectedFileName && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setIsMappingStep(false)}
                  disabled={uploading}
                  className="h-8 text-xs"
                >
                  Cancel
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                onClick={handleConfirmAndUpload}
                disabled={uploading || !canConfirm}
                className="h-8 gap-1.5 bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold"
              >
                {uploading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Uploading CSV...
                  </>
                ) : (
                  'Confirm Mapping & Upload CSV'
                )}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
