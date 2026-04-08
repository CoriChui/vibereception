import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Pencil, Trash2 } from 'lucide-react';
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
import { EditorialSubmitButton } from '@/components/ui/editorial-sheet';
import { salonApi } from '@/lib/api-client';
import type { SalonService } from '@receptionist/shared';

// ── Component props ──────────────────────────────────────────────────────────
export interface ServicesCatalogProps {
  salonId: string;
}

// ── Component ────────────────────────────────────────────────────────────────
export function ServicesCatalog({ salonId }: ServicesCatalogProps) {
  const queryClient = useQueryClient();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingService, setEditingService] = useState<SalonService | undefined>(undefined);
  const [deletingService, setDeletingService] = useState<SalonService | undefined>(undefined);

  const { data: salon } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  const services = salon?.services ?? [];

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
        <div className="border border-dashed border-border/60 px-8 py-20 text-center">
          <p
            className="font-display text-[20px] font-light italic leading-snug text-muted-foreground"
            style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
          >
            No services yet.
          </p>
          <p className="mt-4 text-[10px] uppercase tracking-[0.25em] text-muted-foreground/60">
            Add at least one to continue.
          </p>
          <div className="mt-10 flex items-center justify-center">
            <EditorialSubmitButton type="button" onClick={handleAddService}>
              Add your first service
            </EditorialSubmitButton>
          </div>
        </div>
      ) : (
        <>
          {/* ── Header row — quiet "+ Add a service" link aligned right ───── */}
          <div className="flex items-center justify-end pb-2">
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
              Add a service
            </button>
          </div>

          {/* ── Services list — divided by hairlines ───────────────────────── */}
          <ul className="divide-y divide-border/60 border-y border-border/60">
            {services.map((service) => (
              <li key={service.id} className="group flex items-start justify-between gap-6 py-6">
                <div className="min-w-0 flex-1 space-y-2">
                  {/*
                   * Using <p> rather than <h3> because globals.css maps all
                   * heading tags to Fraunces display with opsz:144, which
                   * over-weights a 15px list-item label. A list-item label is
                   * body text, not a display headline — semantic <p> is
                   * correct and avoids the global serif override.
                   */}
                  <p className="text-[15px] font-medium leading-snug text-foreground">
                    {service.name}
                  </p>
                  {service.description && (
                    <p className="text-[13px] leading-relaxed text-muted-foreground">
                      {service.description}
                    </p>
                  )}
                  <div className="flex items-center gap-4 pt-1 text-[10px] uppercase tracking-[0.22em] text-muted-foreground/70">
                    <span className="tabular-nums">${parseFloat(service.price).toFixed(2)}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{service.durationMinutes} min</span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-5 opacity-60 transition-opacity group-hover:opacity-100">
                  <button
                    type="button"
                    onClick={() => handleEditService(service)}
                    aria-label={`Edit ${service.name}`}
                    className="text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeletingService(service)}
                    aria-label={`Delete ${service.name}`}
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

      {/* Delete confirmation */}
      <AlertDialog
        open={!!deletingService}
        onOpenChange={(open) => {
          if (!open) setDeletingService(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete service?</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete{' '}
              <span className="font-medium text-foreground">{deletingService?.name}</span>? This
              action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteMutation.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteConfirm}
              disabled={deleteMutation.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleteMutation.isPending ? 'Deleting...' : 'Delete'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
