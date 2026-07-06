import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { read, utils } from 'xlsx';

import {
  EditorialField,
  EditorialSubmitButton,
  EditorialCancelButton,
  EditorialTextarea,
  EditorialFormError,
} from '@/components/ui/editorial-sheet';
import { bookingApi } from '@/lib/api-client';

/*
 * SmartImportForm — AI-powered data migration from unsupported booking
 * systems. Supports CSV, Excel (.xlsx/.xls), and plain text files, plus
 * pasted text. Lives in Settings → Booking tab.
 *
 * Excel files are parsed client-side via SheetJS — the first sheet is
 * converted to CSV before sending to the backend. This keeps the backend
 * unchanged (it only deals with raw text).
 */

const ACCEPTED_EXTENSIONS =
  '.csv,.xlsx,.xls,.txt,.pdf,.png,.jpg,.jpeg,.webp,.gif,' +
  'text/csv,text/plain,' +
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,' +
  'application/pdf,image/*';

const SUPPORTED_IMAGE_MIME = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

// Job status → localized label key. Unknown statuses fall back to the raw,
// human-readable form (lower-cased, underscores → spaces).
const STATUS_KEYS = {
  PENDING: 'smartImport.statuses.pending',
  RUNNING: 'smartImport.statuses.running',
  AWAITING_PREVIEW: 'smartImport.statuses.awaitingPreview',
  COMPLETED: 'smartImport.statuses.completed',
  FAILED: 'smartImport.statuses.failed',
} as const;

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

interface SmartImportFormProps {
  onSuccess: () => void;
  onCancel: () => void;
}

export function SmartImportForm({ onSuccess, onCancel }: SmartImportFormProps) {
  const { t } = useTranslation(['salon', 'common']);
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileSize, setFileSize] = useState<number | null>(null);
  /** When set, submit uploads the raw binary file via /upload/file. */
  const [binaryFile, setBinaryFile] = useState<File | null>(null);
  const [source, setSource] = useState<'SMART_IMPORT_CSV' | 'SMART_IMPORT_PASTE'>(
    'SMART_IMPORT_PASTE',
  );
  const [jobId, setJobId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const uploadMutation = useMutation({
    mutationFn: () =>
      binaryFile
        ? bookingApi.smartImportUploadFile(binaryFile)
        : bookingApi.smartImportUpload({ source, rawText: text }),
    onSuccess: (job) => setJobId(job.jobId),
  });

  const { data: job } = useQuery({
    queryKey: ['smart-import', jobId],
    queryFn: () => (jobId ? bookingApi.smartImportJob(jobId) : null),
    enabled: !!jobId,
    refetchInterval: (q) => {
      const status = (q.state.data as { status?: string } | null)?.status;
      return status === 'AWAITING_PREVIEW' || status === 'COMPLETED' || status === 'FAILED'
        ? false
        : 2000;
    },
  });

  const commitMutation = useMutation({
    mutationFn: () => (jobId ? bookingApi.smartImportCommit(jobId) : Promise.reject()),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['bookings'] });
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
      onSuccess();
    },
  });

  function selectFile(file: File) {
    const ext = file.name.split('.').pop()?.toLowerCase();
    const mime = (file.type || '').toLowerCase();
    setFileName(file.name);
    setFileSize(file.size);
    setLocalError(null);

    if (mime === 'application/pdf' || ext === 'pdf') {
      // PDF → send binary to server
      setBinaryFile(file);
      setText('');
      return;
    }
    if (mime.startsWith('image/') || SUPPORTED_IMAGE_MIME.has(`image/${ext}`)) {
      if (!SUPPORTED_IMAGE_MIME.has(mime)) {
        setLocalError(t('smartImport.unsupportedImage', { type: mime || ext }));
        return;
      }
      setBinaryFile(file);
      setText('');
      return;
    }

    // Text-based uploads are parsed client-side as before.
    setBinaryFile(null);
    if (ext === 'xlsx' || ext === 'xls') {
      // Parse Excel → CSV on the client
      const reader = new FileReader();
      reader.onload = () => {
        const workbook = read(reader.result, { type: 'array' });
        const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
        const csv = utils.sheet_to_csv(firstSheet);
        setText(csv);
        setSource('SMART_IMPORT_CSV');
      };
      reader.readAsArrayBuffer(file);
    } else {
      // CSV or plain text — read as text
      const reader = new FileReader();
      reader.onload = () => {
        setText(String(reader.result ?? ''));
        setSource('SMART_IMPORT_CSV');
      };
      reader.readAsText(file);
    }
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    selectFile(file);
  }

  function handleDrop(e: React.DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) selectFile(file);
  }

  const previewBookings = (job?.preview as { bookings?: unknown[] } | null)?.bookings ?? [];

  return (
    <div className="space-y-6">
      {!jobId && (
        <>
          <EditorialField label={t('smartImport.uploadFile.label')} htmlFor="import-file" optional>
            <label
              htmlFor="import-file"
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`flex cursor-pointer flex-col items-start gap-1 border border-dashed px-4 py-3 text-[12px] transition-colors ${
                isDragging
                  ? 'border-accent bg-accent/5 text-foreground'
                  : 'border-border text-muted-foreground hover:border-accent hover:text-foreground'
              }`}
            >
              <input
                id="import-file"
                type="file"
                accept={ACCEPTED_EXTENSIONS}
                onChange={handleFileChange}
                className="sr-only"
              />
              {fileName ? (
                <>
                  <span className="truncate text-foreground">{fileName}</span>
                  <span className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground">
                    {binaryFile
                      ? t('smartImport.uploadFile.sentAsFile', {
                          size: fileSize !== null ? formatBytes(fileSize) : '',
                        })
                      : t('smartImport.uploadFile.parsedAsText', {
                          size: fileSize !== null ? formatBytes(fileSize) : '',
                        })}
                  </span>
                </>
              ) : (
                <>
                  <span>{t('smartImport.uploadFile.prompt')}</span>
                  <span className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground/60">
                    {t('smartImport.uploadFile.formats')}
                  </span>
                </>
              )}
            </label>
          </EditorialField>
          <EditorialField label={t('smartImport.paste.label')} htmlFor="paste">
            <EditorialTextarea
              id="paste"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setFileName(null);
                setFileSize(null);
                setBinaryFile(null);
                setSource('SMART_IMPORT_PASTE');
              }}
              placeholder={t('smartImport.paste.placeholder')}
              rows={6}
            />
          </EditorialField>
          {localError && <EditorialFormError>{localError}</EditorialFormError>}
          {uploadMutation.isError && (
            <EditorialFormError>
              {uploadMutation.error instanceof Error
                ? uploadMutation.error.message
                : t('smartImport.uploadFailed')}
            </EditorialFormError>
          )}
          <div className="flex items-center justify-end gap-6">
            <EditorialCancelButton type="button" onClick={onCancel}>
              {t('common:actions.cancel')}
            </EditorialCancelButton>
            <EditorialSubmitButton
              type="button"
              onClick={() => uploadMutation.mutate()}
              loading={uploadMutation.isPending}
              loadingText={t('smartImport.uploading')}
              disabled={!binaryFile && !text.trim()}
            >
              {fileName
                ? t('smartImport.uploadNamed', { name: fileName })
                : t('smartImport.upload')}
            </EditorialSubmitButton>
          </div>
        </>
      )}

      {jobId && job && (
        <div className="space-y-4">
          <p className="text-[12px] text-muted-foreground">
            {t('smartImport.statusLabel')}{' '}
            <span className="text-foreground">
              {job.status in STATUS_KEYS
                ? t(STATUS_KEYS[job.status as keyof typeof STATUS_KEYS])
                : job.status.replace('_', ' ').toLowerCase()}
            </span>
          </p>
          {job.status === 'RUNNING' || job.status === 'PENDING' ? (
            <div className="flex items-center gap-3 text-[12px] text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
              {t('smartImport.extracting')}
            </div>
          ) : null}
          {job.status === 'AWAITING_PREVIEW' && (
            <>
              <p className="text-[12px] text-foreground">
                {t('smartImport.found', { count: previewBookings.length })}
              </p>
              <p className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground">
                {t('smartImport.consent')}
              </p>
              <div className="flex items-center justify-end gap-6">
                <EditorialCancelButton type="button" onClick={onCancel}>
                  {t('smartImport.discard')}
                </EditorialCancelButton>
                <EditorialSubmitButton
                  type="button"
                  onClick={() => commitMutation.mutate()}
                  loading={commitMutation.isPending}
                  loadingText={t('importServices.importing')}
                >
                  {t('smartImport.importCount', { count: previewBookings.length })}
                </EditorialSubmitButton>
              </div>
            </>
          )}
          {job.status === 'FAILED' && (
            <EditorialFormError>
              {job.errorMessage ?? t('smartImport.importFailed')}
            </EditorialFormError>
          )}
        </div>
      )}
    </div>
  );
}
