import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ServicesCatalog } from '@/components/salon/services-catalog';
import { salonApi } from '@/lib/api-client';

interface ServicesStepProps {
  onNext: () => void;
  onBack: () => void;
  isFirst?: boolean;
  isLast?: boolean;
}

export function ServicesStep({ onNext, onBack, isFirst = false, isLast = false }: ServicesStepProps) {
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
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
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
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">Add your services</CardTitle>
      </CardHeader>

      <CardContent className="space-y-6">
        {salonId && <ServicesCatalog salonId={salonId} />}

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
  );
}
