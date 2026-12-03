'use client';

export function PctiendaLogo({
  className = '',
}: {
  className?: string;
}) {
  return (
    <span className={`inline-flex items-center select-none shrink-0 bg-white ${className}`}>
      <img
        src="/images/pctienda/logo.webp"
        alt="PC Tienda y Reparación"
        className="h-9 sm:h-11 lg:h-12 w-auto object-contain"
      />
    </span>
  );
}
