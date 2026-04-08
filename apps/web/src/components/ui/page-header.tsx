/*
 * Editorial page header — canonical 44px Fraunces treatment with a champagne
 * hairline and optional italic subtitle. Mirrors the pattern pioneered in the
 * Settings page refactor. Use for the single H1 at the top of a dashboard
 * page. For section titles inside a page, use <SectionHeader /> instead.
 */

interface PageHeaderProps {
  title: string;
  description?: string;
}

export function PageHeader({ title, description }: PageHeaderProps) {
  return (
    <header className="space-y-6">
      <h1
        className="font-display text-[44px] font-light leading-[0.9] tracking-[-0.02em] text-foreground"
        style={{ fontVariationSettings: "'opsz' 144, 'SOFT' 100, 'wght' 320" }}
      >
        {title}
      </h1>
      <div className="h-px w-12 bg-accent" />
      {description && (
        <p
          className="font-display text-[14px] font-light italic leading-snug text-muted-foreground"
          style={{ fontVariationSettings: "'opsz' 36, 'SOFT' 100, 'wght' 300" }}
        >
          {description}
        </p>
      )}
    </header>
  );
}
