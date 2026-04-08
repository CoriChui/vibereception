import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

/*
 * LEGACY fallback button.
 *
 * For the editorial dashboard aesthetic, prefer <EditorialSubmitButton> and
 * <EditorialCancelButton> from `@/components/ui/editorial-sheet`. This Button
 * exists only for places that still need a neutral shadcn-style fallback
 * (e.g. alert dialog actions). Do not use for primary CTAs on editorial
 * pages — it will break the typographic system.
 */
const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-sm text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90',
        destructive: 'bg-destructive text-destructive-foreground hover:bg-destructive/90',
        outline: 'border border-border bg-transparent text-foreground hover:bg-secondary',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-accent',
        ghost: 'text-foreground hover:bg-accent',
        // IG link: bold IG blue, no underline
        link: 'text-primary hover:opacity-70',
      },
      size: {
        // IG medium = 36px tall, 16px horizontal padding
        default: 'h-9 px-4 text-sm',
        // IG small ≈ 28px
        sm: 'h-7 px-3 text-xs',
        // IG large ≈ 44px (used for primary CTAs on mobile)
        lg: 'h-11 px-5 text-base',
        // Icon button = 36px square
        icon: 'h-9 w-9',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />
    );
  },
);
Button.displayName = 'Button';

export { Button, buttonVariants };
