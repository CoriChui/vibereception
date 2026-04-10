import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
  '.csv,.xlsx,.xls,.txt,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel';

interface SmartImportFormProps {
  onSuccess: () => void;
  onCancel: () => void;
}

export function SmartImportForm({ onSuccess, onCancel }: SmartImportFormProps) {
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [source, setSource] = useState<'SMART_IMPORT_CSV' | 'SMART_IMPORT_PASTE'>(
    'SMART_IMPORT_PASTE',
  );
  const [jobId, setJobId] = useState<string | null>(null);

  const uploadMutation = useMutation({
    mutationFn: () => bookingApi.smartImportUpload({ source, rawText: text }),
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

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    const ext = file.name.split('.').pop()?.toLowerCase();
    setFileName(file.name);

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

  const previewBookings = (job?.preview as { bookings?: unknown[] } | null)?.bookings ?? [];

  return (
    <div className="space-y-6">
      {!jobId && (
        <>
          <EditorialField label="Upload file" htmlFor="import-file" optional>
            <input
              id="import-file"
              type="file"
              accept={ACCEPTED_EXTENSIONS}
              onChange={handleFileChange}
              className="block text-[12px] text-muted-foreground file:mr-4 file:border-0 file:bg-transparent file:text-[10px] file:font-medium file:uppercase file:tracking-[0.22em] file:text-foreground hover:file:text-accent"
            />
            <p className="mt-1 text-[10px] text-muted-foreground/60">
              CSV, Excel (.xlsx, .xls), or plain text
            </p>
          </EditorialField>
          <EditorialField label="Or paste appointments" htmlFor="paste">
            <EditorialTextarea
              id="paste"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setFileName(null);
                setSource('SMART_IMPORT_PASTE');
              }}
              placeholder="Sarah Smith, haircut, Thursday 2pm, sarah@example.com&#10;..."
              rows={6}
            />
          </EditorialField>
          {uploadMutation.isError && (
            <EditorialFormError>Upload failed — please try again.</EditorialFormError>
          )}
          <div className="flex items-center justify-end gap-6">
            <EditorialCancelButton type="button" onClick={onCancel}>
              Cancel
            </EditorialCancelButton>
            <EditorialSubmitButton
              type="button"
              onClick={() => uploadMutation.mutate()}
              loading={uploadMutation.isPending}
              loadingText="Uploading"
              disabled={!text.trim()}
            >
              Upload{fileName ? ` "${fileName}"` : ''}
            </EditorialSubmitButton>
          </div>
        </>
      )}

      {jobId && job && (
        <div className="space-y-4">
          <p className="text-[12px] text-muted-foreground">
            Status:{' '}
            <span className="text-foreground">{job.status.replace('_', ' ').toLowerCase()}</span>
          </p>
          {job.status === 'RUNNING' || job.status === 'PENDING' ? (
            <div className="flex items-center gap-3 text-[12px] text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
              Extracting bookings…
            </div>
          ) : null}
          {job.status === 'AWAITING_PREVIEW' && (
            <>
              <p className="text-[12px] text-foreground">
                Found {previewBookings.length} booking{previewBookings.length !== 1 ? 's' : ''}.
                Review and confirm below.
              </p>
              <p className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground">
                By committing you consent to importing these records into your Customer + Booking
                tables.
              </p>
              <div className="flex items-center justify-end gap-6">
                <EditorialCancelButton type="button" onClick={onCancel}>
                  Discard
                </EditorialCancelButton>
                <EditorialSubmitButton
                  type="button"
                  onClick={() => commitMutation.mutate()}
                  loading={commitMutation.isPending}
                  loadingText="Importing"
                >
                  Import {previewBookings.length}
                </EditorialSubmitButton>
              </div>
            </>
          )}
          {job.status === 'FAILED' && (
            <EditorialFormError>{job.errorMessage ?? 'Import failed'}</EditorialFormError>
          )}
        </div>
      )}
    </div>
  );
}
