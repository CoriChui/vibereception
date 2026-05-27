import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';

import {
  EditorialSheet,
  EditorialSheetContent,
  EditorialSheetBody,
  EditorialSheetFooter,
  EditorialSheetSpacer,
  EditorialCheckbox,
  EditorialInput,
  EditorialSubmitButton,
  EditorialCancelButton,
  EditorialFormError,
} from '@/components/ui/editorial-sheet';
import { bookingApi, salonApi, type ImportableService } from '@/lib/api-client';
import { getCurrencySymbol } from '@/lib/currency';
import { cn } from '@/lib/utils';

/*
 * ImportServicesDialog — provider-aware bulk import UI for the salon
 * services catalog.
 *
 * Flow:
 *   1. Fetch the active provider's importable catalog via
 *      bookingApi.getImportableServices().
 *   2. Render a list of editable rows — each pre-filled with name +
 *      duration + optional price (Square) or empty price (Calendly) +
 *      optional description.
 *   3. Require a valid price on every checked row before Import is enabled.
 *   4. Submit via salonApi.batchImportServices which upserts server-side.
 *   5. On success, invalidate the salon query so the catalog refreshes.
 *
 * Rows are individually checkable so the salon can skip event types /
 * catalog items they don't want in VibeReception (e.g. internal staff
 * meetings on a shared Calendly account).
 */

const PROVIDER_LABELS: Record<string, string> = {
  CALENDLY: 'Calendly',
  SQUARE: 'Square',
  GOOGLE_CALENDAR: 'Google Calendar',
  APPLE_CALENDAR: 'Apple Calendar',
  BUILT_IN: 'Built-in scheduler',
};

interface ImportRowState {
  externalId: string;
  /**
   * Read-only — sourced from the provider. Locking name at import time
   * keeps the 1:1 mapping with the provider's event type / catalog
   * item intact, so a future "sync" re-import won't overwrite user
   * edits. Post-import, the salon owner can still rename the row via
   * the standard Edit Service dialog on the Services tab if they
   * really want to diverge from the provider's naming.
   */
  name: string;
  description: string;
  price: string;
  /** Read-only — sourced from the provider. */
  durationMinutes: number;
  /** Whether this row will be included on submit. */
  included: boolean;
}

interface ImportServicesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ImportServicesDialog({ open, onOpenChange }: ImportServicesDialogProps) {
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<ImportRowState[]>([]);

  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
    enabled: open,
  });
  const currencySymbol = getCurrencySymbol(salon?.currency);

  const {
    data: importable,
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: ['importable-services'],
    queryFn: () => bookingApi.getImportableServices(),
    enabled: open,
    // Only cache briefly — salon owner might add a Calendly event type
    // and immediately re-open this dialog, so stale-while-revalidate is
    // the wrong default here.
    staleTime: 0,
  });

  // Seed row state whenever the fetched list changes.
  useEffect(() => {
    if (!importable?.services) return;
    setRows(
      importable.services.map((svc: ImportableService) => ({
        externalId: svc.externalId,
        name: svc.name,
        description: svc.description ?? '',
        price: svc.priceCents !== undefined ? (svc.priceCents / 100).toFixed(2) : '',
        durationMinutes: svc.durationMinutes,
        included: true,
      })),
    );
  }, [importable?.services]);

  const importMutation = useMutation({
    mutationFn: () => {
      if (!importable) throw new Error('No importable catalog loaded');
      const selected = rows.filter((r) => r.included);
      return salonApi.batchImportServices({
        provider: importable.provider,
        services: selected.map((r) => ({
          name: r.name,
          description: r.description || undefined,
          price: r.price,
          durationMinutes: r.durationMinutes,
          externalServiceId: r.externalId,
        })),
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['salon'] });
      onOpenChange(false);
    },
  });

  function updateRow(externalId: string, patch: Partial<ImportRowState>) {
    setRows((prev) => prev.map((r) => (r.externalId === externalId ? { ...r, ...patch } : r)));
  }

  const includedRows = rows.filter((r) => r.included);
  const pricePattern = /^\d+(\.\d{1,2})?$/;
  const allIncludedHavePrices =
    includedRows.length > 0 && includedRows.every((r) => pricePattern.test(r.price));

  const providerLabel = importable
    ? (PROVIDER_LABELS[importable.provider] ?? importable.provider)
    : '';

  return (
    <EditorialSheet open={open} onOpenChange={onOpenChange}>
      <EditorialSheetContent
        title={`Import from ${providerLabel || 'provider'}`}
        subtitle={
          importable?.provider === 'CALENDLY'
            ? 'Names and durations come from Calendly and stay in sync. Add a price to each — Calendly doesn\u2019t store those, so that part is on you.'
            : importable?.provider === 'SQUARE'
              ? 'Names, durations, and prices come from your Square catalog and stay in sync. You can tweak the description or override a price before importing.'
              : 'Review the catalog from your booking provider and confirm.'
        }
      >
        <EditorialSheetBody>
          {isLoading && (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" strokeWidth={1.5} />
            </div>
          )}

          {isError && (
            <EditorialFormError>
              Could not load services from {providerLabel}.{' '}
              <button
                type="button"
                onClick={() => void refetch()}
                className="underline underline-offset-2 hover:text-foreground"
              >
                Retry
              </button>
            </EditorialFormError>
          )}

          {!isLoading && !isError && importable && !importable.supportsImport && (
            <div className="border border-dashed border-border/60 p-10 text-center">
              <p
                className="font-display text-[18px] font-light italic leading-snug text-muted-foreground"
                style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
              >
                {providerLabel} has no importable catalog.
              </p>
              <p className="mt-4 text-[12px] leading-relaxed text-muted-foreground">
                Providers like Google Calendar, Apple Calendar, and the built-in scheduler
                don&apos;t maintain a separate service catalog. Add your services manually in the
                Services tab instead.
              </p>
            </div>
          )}

          {!isLoading && !isError && importable?.supportsImport && rows.length === 0 && (
            <div className="border border-dashed border-border/60 p-10 text-center">
              <p
                className="font-display text-[18px] font-light italic leading-snug text-muted-foreground"
                style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
              >
                No services found in {providerLabel}.
              </p>
              <p className="mt-4 text-[12px] leading-relaxed text-muted-foreground">
                Create at least one event type / catalog item in {providerLabel} first, then come
                back and hit retry.
              </p>
              <div className="mt-6">
                <EditorialCancelButton type="button" onClick={() => void refetch()}>
                  Retry
                </EditorialCancelButton>
              </div>
            </div>
          )}

          {!isLoading && rows.length > 0 && (
            <div className="space-y-6">
              <p className="text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground">
                {includedRows.length} of {rows.length} selected
              </p>
              <ul className="divide-y divide-border/60 border-y border-border/60">
                {rows.map((row) => {
                  const hasDescription = row.description || importable?.provider === 'SQUARE';
                  return (
                    <li
                      key={row.externalId}
                      className={cn(
                        'flex items-center gap-5 py-6 transition-opacity',
                        !row.included && 'opacity-40',
                      )}
                    >
                      <EditorialCheckbox
                        checked={row.included}
                        onChange={(next) => updateRow(row.externalId, { included: next })}
                        aria-label={`Include ${row.name}`}
                      />

                      {/*
                       * Left column: name is the visual anchor (serif display
                       * so it matches the row's tall right column and doesn't
                       * get visually outweighed by the price-input underline),
                       * duration/source as a muted caption beneath. Both are
                       * read-only — see the ImportRowState comment for why.
                       */}
                      <div className="min-w-0 flex-1 space-y-1">
                        <p
                          className="font-display text-[20px] font-light leading-tight text-foreground"
                          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 340" }}
                        >
                          {row.name}
                        </p>
                        <p className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground/70">
                          {row.durationMinutes} min · from {providerLabel}
                        </p>
                        {hasDescription && (
                          <div className="pt-2">
                            <EditorialInput
                              value={row.description}
                              onChange={(e) =>
                                updateRow(row.externalId, { description: e.target.value })
                              }
                              disabled={!row.included}
                              placeholder="Optional — how the AI describes this service"
                            />
                          </div>
                        )}
                      </div>

                      {/*
                       * Right column: price input with a tight fixed width.
                       * No EditorialField label — the "$" adornment + placeholder
                       * is enough context without stretching the row vertically
                       * past the left column's height.
                       */}
                      <div className="w-[120px] shrink-0">
                        <EditorialInput
                          value={row.price}
                          onChange={(e) => updateRow(row.externalId, { price: e.target.value })}
                          placeholder="0.00"
                          inputMode="decimal"
                          leftAdornment={currencySymbol}
                          disabled={!row.included}
                          aria-label={`Price for ${row.name}`}
                          aria-invalid={
                            row.included && row.price !== '' && !pricePattern.test(row.price)
                          }
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {importMutation.isError && (
            <EditorialFormError>
              Import failed —{' '}
              {importMutation.error instanceof Error
                ? importMutation.error.message
                : 'please try again'}
            </EditorialFormError>
          )}
        </EditorialSheetBody>

        <EditorialSheetFooter>
          <EditorialCancelButton type="button" onClick={() => onOpenChange(false)}>
            Cancel
          </EditorialCancelButton>
          <EditorialSheetSpacer />
          {rows.length > 0 && (
            <EditorialSubmitButton
              type="button"
              onClick={() => importMutation.mutate()}
              disabled={!allIncludedHavePrices || includedRows.length === 0}
              loading={importMutation.isPending}
              loadingText="Importing"
            >
              Import {includedRows.length}
            </EditorialSubmitButton>
          )}
        </EditorialSheetFooter>
      </EditorialSheetContent>
    </EditorialSheet>
  );
}
