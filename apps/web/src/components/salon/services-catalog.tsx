import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Trans, useTranslation } from 'react-i18next';
import { Pencil, Trash2, Download } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { ServiceFormDialog } from '@/components/onboarding/steps/service-form-dialog';
import { ImportServicesDialog } from '@/components/salon/import-services-dialog';
import { EditorialSubmitButton } from '@/components/ui/editorial-sheet';
import { bookingApi, salonApi } from '@/lib/api-client';
import { formatPrice } from '@/lib/currency';
import type { SalonService } from '@receptionist/shared';

const IMPORT_PROVIDER_LABELS: Record<string, string> = {
  CALENDLY: 'Calendly',
  SQUARE: 'Square',
};

// ── Component props ──────────────────────────────────────────────────────────
export interface ServicesCatalogProps {
  salonId: string;
}

// ── Component ────────────────────────────────────────────────────────────────
export function ServicesCatalog({ salonId }: ServicesCatalogProps) {
  const { t } = useTranslation(['salon', 'common']);
  const queryClient = useQueryClient();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [editingService, setEditingService] = useState<SalonService | undefined>(undefined);
  const [deletingService, setDeletingService] = useState<SalonService | undefined>(undefined);

  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  // Booking status drives the visibility of the "Import from <provider>"
  // button. Only providers with a catalog concept (Calendly, Square)
  // get the import affordance; Google/Apple/Fresha/Built-in users only
  // see the manual "Add a service" flow.
  const { data: bookingStatus } = useQuery({
    queryKey: ['booking-status'],
    queryFn: () => bookingApi.getStatus(),
  });

  const services = salon?.services ?? [];

  const importProvider = bookingStatus?.activeProvider ?? null;
  const importLabel = importProvider ? IMPORT_PROVIDER_LABELS[importProvider] : null;
  const canImport = importLabel !== null;

  const deleteMutation = useMutation({
    mutationFn: (serviceId: string) => salonApi.deleteSalonService(salonId, serviceId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['salon'] });
      setDeletingService(undefined);
    },
  });

  function handleAddService() {
    setEditingService(undefined);
    setDialogOpen(true);
  }

  function handleEditService(service: SalonService) {
    setEditingService(service);
    setDialogOpen(true);
  }

  function handleDeleteConfirm() {
    if (deletingService) {
      deleteMutation.mutate(deletingService.id);
    }
  }

  return (
    <>
      {services.length === 0 ? (
        // ── Empty state — quiet editorial invitation ──────────────────────
        // CTA hierarchy inverts based on whether the active provider has
        // a native catalog: on Calendly/Square, "Import" is the primary
        // (filled) button because it's the recommended path — it creates
        // drift-proof ID-linked services in one bulk action and avoids
        // the "I typed a service that doesn't exist on Calendly" gotcha.
        // Manual add becomes the quiet secondary link. On providers
        // without a catalog (Google/Apple/Fresha/Built-in), manual add
        // is the only option and stays primary.
        <div className="border border-dashed border-border/60 px-8 py-20 text-center">
          <p
            className="font-display text-[20px] font-light italic leading-snug text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            {t('servicesCatalog.empty.title')}
          </p>
          <p className="mt-4 text-[10px] uppercase tracking-[0.25em] text-muted-foreground/60">
            {canImport
              ? t('servicesCatalog.empty.importHint', {
                  provider: importLabel ?? t('servicesCatalog.empty.importHintFallback'),
                })
              : t('servicesCatalog.empty.manualHint')}
          </p>
          <div className="mt-10 flex items-center justify-center gap-8">
            {canImport ? (
              <>
                <EditorialSubmitButton type="button" onClick={() => setImportDialogOpen(true)}>
                  {t('servicesCatalog.empty.importButton', { provider: importLabel })}
                </EditorialSubmitButton>
                <button
                  type="button"
                  onClick={handleAddService}
                  className="group flex items-center gap-3 text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground transition-colors hover:text-foreground"
                >
                  <span
                    className="font-display text-[14px] italic leading-none transition-colors group-hover:text-accent"
                    style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
                  >
                    +
                  </span>
                  {t('servicesCatalog.empty.addManually')}
                </button>
              </>
            ) : (
              <EditorialSubmitButton type="button" onClick={handleAddService}>
                {t('servicesCatalog.empty.addFirst')}
              </EditorialSubmitButton>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* ── Header row — "Import" + "+ Add a service" links aligned right ───── */}
          <div className="flex items-center justify-end gap-6 pb-2">
            {canImport && (
              <button
                type="button"
                onClick={() => setImportDialogOpen(true)}
                className="group flex items-center gap-2 text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground transition-colors hover:text-foreground"
              >
                <Download
                  className="h-3 w-3 transition-colors group-hover:text-accent"
                  strokeWidth={1.5}
                />
                {t('servicesCatalog.importButton', { provider: importLabel })}
              </button>
            )}
            <button
              type="button"
              onClick={handleAddService}
              className="group flex items-center gap-3 text-[10px] font-medium uppercase tracking-[0.25em] text-muted-foreground transition-colors hover:text-foreground"
            >
              <span
                className="font-display text-[14px] italic leading-none transition-colors group-hover:text-accent"
                style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
              >
                +
              </span>
              {t('servicesCatalog.addService')}
            </button>
          </div>

          {/* ── Services list — divided by hairlines ───────────────────────── */}
          <ul className="divide-y divide-border/60 border-y border-border/60">
            {services.map((service) => (
              <li
                key={service.id}
                className="group flex items-center justify-between gap-4 sm:gap-6 py-3 sm:py-4 md:py-6"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  {/*
                   * Serif display name — matches the import dialog and the
                   * rest of the editorial system. The inline
                   * font-variation-settings use `opsz: 36` so we get the
                   * optical-size variant tuned for card/list labels, not
                   * the 144-opsz display headline Fraunces maps headings to
                   * by default in globals.css. Kept on <p> (not <h3>) so
                   * the global heading override doesn't fight us.
                   */}
                  <p
                    className="font-display text-[20px] font-light leading-tight text-foreground"
                    style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 340" }}
                  >
                    {service.name}
                  </p>
                  {service.description && (
                    <p className="pt-0.5 text-[12px] leading-relaxed text-muted-foreground">
                      {service.description}
                    </p>
                  )}
                  <div className="flex items-center gap-3 pt-1 text-[10px] uppercase tracking-[0.22em] text-muted-foreground/70">
                    <span className="tabular-nums">
                      {formatPrice(service.price, salon?.currency)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {t('units.minutesShort', { count: service.durationMinutes })}
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-5 opacity-60 transition-opacity group-hover:opacity-100">
                  <button
                    type="button"
                    onClick={() => handleEditService(service)}
                    aria-label={t('servicesCatalog.editAria', { name: service.name })}
                    className="text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeletingService(service)}
                    aria-label={t('servicesCatalog.deleteAria', { name: service.name })}
                    className="text-muted-foreground transition-colors hover:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      {/* Add/Edit dialog */}
      <ServiceFormDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        salonId={salonId}
        service={editingService}
      />

      {/* Import from provider dialog */}
      <ImportServicesDialog open={importDialogOpen} onOpenChange={setImportDialogOpen} />

      {/* Delete confirmation */}
      <AlertDialog
        open={!!deletingService}
        onOpenChange={(open) => {
          if (!open) setDeletingService(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('servicesCatalog.deleteDialog.title')}</AlertDialogTitle>
            <AlertDialogDescription>
              <Trans
                t={t}
                i18nKey="servicesCatalog.deleteDialog.description"
                values={{ name: deletingService?.name ?? '' }}
                components={{ strong: <span className="font-medium text-foreground" /> }}
              />
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteMutation.isPending}>
              {t('common:actions.cancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteConfirm}
              disabled={deleteMutation.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleteMutation.isPending
                ? t('servicesCatalog.deleteDialog.deleting')
                : t('common:actions.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
