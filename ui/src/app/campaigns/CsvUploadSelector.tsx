'use client';

import { AlertTriangle, CheckCircle2, FileSpreadsheet, Loader2, RefreshCw, UploadCloud } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { getPresignedUploadUrlApiV1S3PresignedUploadUrlPost } from '@/client/sdk.gen';
import { parseCsvPreview, type CsvPreviewData } from '@/lib/csvPreview';
import logger from '@/lib/logger';

interface CsvUploadSelectorProps {
  onFileUploaded: (fileKey: string, fileName: string) => void;
  selectedFileName?: string;
}

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB

export default function CsvUploadSelector({ onFileUploaded, selectedFileName }: CsvUploadSelectorProps) {
  const [uploading, setUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [preview, setPreview] = useState<CsvPreviewData | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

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
      setPreview(parsed);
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

  const handleFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) processFile(file);
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (uploading) return;
    const file = event.dataTransfer.files?.[0];
    if (file) processFile(file);
  };

  return (
    <div className="space-y-3">
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv"
        onChange={handleFileSelect}
        className="hidden"
      />

      {selectedFileName && !uploading ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-muted/25 px-4 py-3.5">
            <div className="flex items-center gap-3 min-w-0">
              <div className="h-9 w-9 rounded-lg bg-orange-500/10 border border-orange-500/20 flex items-center justify-center shrink-0">
                <FileSpreadsheet className="h-4 w-4 text-orange-500" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-medium text-foreground truncate">{selectedFileName}</p>
                <p className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="h-3 w-3" />
                  {preview ? `${preview.totalRows.toLocaleString()} rows ready` : 'Ready for campaign'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted transition-colors cursor-pointer shrink-0"
            >
              <RefreshCw className="h-3 w-3 text-muted-foreground" />
              Replace
            </button>
          </div>

          {preview && preview.headers.length > 0 && (
            <div className="rounded-lg border border-border bg-card overflow-hidden">
              {/* Validation & Detected Columns Bar */}
              <div className="px-3.5 py-2.5 border-b border-border bg-muted/20 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  {preview.phoneColumnIndex === -1 ? (
                    <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 font-medium text-rose-600 dark:text-rose-400">
                      <AlertTriangle className="h-3 w-3" />
                      No phone column detected
                    </span>
                  ) : (
                    <>
                      <span className="inline-flex items-center rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-600 dark:text-emerald-400 tabular-nums">
                        {preview.validCount.toLocaleString()} valid
                      </span>
                      {preview.invalidCount > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/25 bg-rose-500/10 px-2 py-0.5 font-medium text-rose-600 dark:text-rose-400 tabular-nums">
                          <AlertTriangle className="h-3 w-3" />
                          {preview.invalidCount.toLocaleString()} invalid/empty
                        </span>
                      )}
                      {preview.duplicateCount > 0 && (
                        <span className="inline-flex items-center rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 font-medium text-amber-600 dark:text-amber-400 tabular-nums">
                          {preview.duplicateCount.toLocaleString()} duplicates
                        </span>
                      )}
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  {preview.headers.slice(0, 6).map((h, i) => (
                    <span
                      key={`${h}-${i}`}
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        i === preview.phoneColumnIndex
                          ? 'bg-orange-500/10 text-orange-600 dark:text-orange-400 border border-orange-500/20'
                          : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {i === preview.phoneColumnIndex ? h : `{{${h}}}`}
                    </span>
                  ))}
                  {preview.headers.length > 6 && (
                    <span className="text-[10px] text-muted-foreground px-1">
                      +{preview.headers.length - 6} more
                    </span>
                  )}
                </div>
              </div>

              {/* First 8 Rows Preview */}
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
      ) : (
        <div
          role="button"
          tabIndex={0}
          onClick={() => !uploading && fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if ((e.key === 'Enter' || e.key === ' ') && !uploading) {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            if (!uploading) setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`rounded-lg border border-dashed px-6 py-7 text-center transition-colors cursor-pointer ${
            isDragging
              ? 'border-orange-500 bg-orange-500/5'
              : 'border-border bg-muted/20 hover:border-foreground/30 hover:bg-muted/35'
          } ${uploading ? 'opacity-70 cursor-not-allowed' : ''}`}
        >
          {uploading ? (
            <div className="flex flex-col items-center gap-2">
              <Loader2 className="h-6 w-6 animate-spin text-orange-500" />
              <p className="text-xs font-medium text-foreground">Uploading CSV...</p>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2">
              <div className="h-10 w-10 rounded-full border border-border bg-background flex items-center justify-center">
                <UploadCloud className="h-4 w-4 text-orange-500" />
              </div>
              <div className="space-y-0.5">
                <p className="text-xs font-medium text-foreground">
                  Drop your CSV file here, or <span className="text-orange-500">browse</span>
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Must include a <span className="font-mono text-foreground/80">phone_number</span> column (max 10MB)
                </p>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
