import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Pencil, Trash2, Clock, DollarSign, PackageOpen } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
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
import { ServiceFormDialog } from './service-form-dialog';
import { salonApi } from '@/lib/api-client';
import type { SalonService } from '@receptionist/shared';

interface ServicesStepProps {
  onNext: () => void;
  onBack: () => void;
  isFirst?: boolean;
  isLast?: boolean;
}

export function ServicesStep({ onNext, onBack, isFirst = false, isLast = false }: ServicesStepProps) {
  const queryClient = useQueryClient();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingService, setEditingService] = useState<SalonService | undefined>(undefined);
  const [deletingService, setDeletingService] = useState<SalonService | undefined>(undefined);
  const [showMinWarning, setShowMinWarning] = useState(false);

  const {
    data: salon,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['salon'],
    queryFn: () => salonApi.getSalon(),
  });

  const services = salon?.services ?? [];
  const salonId = salon?.id ?? '';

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

  function handleContinue() {
    if (services.length === 0) {
      setShowMinWarning(true);
      return;
    }
    setShowMinWarning(false);
    onNext();
  }

  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">Add your services</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-muted-foreground">Loading services...</p>
        </CardContent>
      </Card>
    );
  }

  if (error) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">Add your services</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-destructive text-sm">
            Failed to load services. Please refresh the page.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-4">
          <CardTitle className="text-xl">Add your services</CardTitle>
          <Button size="sm" onClick={handleAddService} disabled={!salonId} className="gap-1.5">
            <Plus className="h-4 w-4" />
            Add Service
          </Button>
        </CardHeader>

        <CardContent className="space-y-6">
          {services.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border py-12 text-center">
              <PackageOpen className="h-10 w-10 text-muted-foreground/50" />
              <div>
                <p className="text-sm font-medium text-foreground">No services yet</p>
                <p className="text-sm text-muted-foreground">
                  Add at least one service to continue.
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={handleAddService}
                disabled={!salonId}
                className="gap-1.5"
              >
                <Plus className="h-4 w-4" />
                Add your first service
              </Button>
            </div>
          ) : (
            <ul className="space-y-3">
              {services.map((service) => (
                <li
                  key={service.id}
                  className="flex items-start justify-between rounded-lg border border-border bg-card p-4 gap-4"
                >
                  <div className="flex-1 min-w-0 space-y-1">
                    <p className="font-medium leading-snug truncate">{service.name}</p>
                    {service.description && (
                      <p className="text-sm text-muted-foreground line-clamp-2">
                        {service.description}
                      </p>
                    )}
                    <div className="flex items-center gap-4 pt-0.5">
                      <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
                        <DollarSign className="h-3.5 w-3.5" />
                        {parseFloat(service.price).toFixed(2)}
                      </span>
                      <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
                        <Clock className="h-3.5 w-3.5" />
                        {service.durationMinutes} min
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      onClick={() => handleEditService(service)}
                      aria-label={`Edit ${service.name}`}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-destructive hover:text-destructive"
                      onClick={() => setDeletingService(service)}
                      aria-label={`Delete ${service.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {showMinWarning && (
            <p className="text-sm text-destructive font-medium">
              Please add at least one service before continuing.
            </p>
          )}

          <div className="flex items-center justify-between pt-2">
            <Button
              variant="ghost"
              onClick={onBack}
              disabled={isFirst}
              className="gap-1.5"
            >
              Back
            </Button>

            <Button onClick={handleContinue} className="gap-1.5">
              {isLast ? 'Finish' : 'Continue'}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Add/Edit dialog */}
      {salonId && (
        <ServiceFormDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          salonId={salonId}
          service={editingService}
        />
      )}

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
