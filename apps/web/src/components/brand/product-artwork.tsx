import type { ProductCategory } from '@/lib/contracts';

const CATEGORY_ACCENTS: Record<ProductCategory, { bg: string; badge: string; label: string }> = {
  CPU: { bg: 'from-[#eff0f5] to-[#dfe6fb]', badge: '#005bd3', label: 'PROCESADOR' },
  MOTHERBOARD: { bg: 'from-[#eff0f5] to-[#e4eafb]', badge: '#0e1b4d', label: 'MOTHERBOARD' },
  RAM: { bg: 'from-[#eff0f5] to-[#e0ebff]', badge: '#4770db', label: 'MEMORIA RAM' },
  GPU: { bg: 'from-[#eef1fb] to-[#fde8e4]', badge: '#e32402', label: 'GRÁFICOS GPU' },
  STORAGE: { bg: 'from-[#eff0f5] to-[#e2f2ee]', badge: '#005bd3', label: 'SSD NVME' },
  PSU: { bg: 'from-[#eff0f5] to-[#e6e9f5]', badge: '#0e1b4d', label: 'FUENTE PSU' },
  CASE: { bg: 'from-[#eff0f5] to-[#e3eafc]', badge: '#4770db', label: 'GABINETE' },
  COOLER: { bg: 'from-[#eff0f5] to-[#dff0fc]', badge: '#005bd3', label: 'ENFRIAMIENTO' },
  MONITOR: { bg: 'from-[#eff0f5] to-[#dfe6fb]', badge: '#0e1b4d', label: 'MONITOR' },
  LAPTOP: { bg: 'from-[#eff0f5] to-[#dfe6fb]', badge: '#005bd3', label: 'LAPTOP' },
  PERIPHERAL: { bg: 'from-[#eff0f5] to-[#e5ebfc]', badge: '#4770db', label: 'PERIFÉRICO' },
  SERVICE: { bg: 'from-[#eff0f5] to-[#e0ecff]', badge: '#005bd3', label: 'TALLER' },
};

export function ProductArtwork({
  category,
  brand,
  imageUrl,
  alt,
  className = '',
}: {
  category: ProductCategory;
  brand?: string;
  imageUrl?: string;
  alt?: string;
  className?: string;
}) {
  if (imageUrl) {
    return (
      <div
        className={`relative w-full h-full flex items-center justify-center rounded-xl bg-white overflow-hidden ${className}`}
      >
        <img
          src={imageUrl}
          alt={alt ?? brand ?? category}
          loading="lazy"
          className="w-full h-full object-contain p-2 sm:p-3 transition-transform duration-200 group-hover:scale-[1.03]"
        />
      </div>
    );
  }

  const palette = CATEGORY_ACCENTS[category] ?? CATEGORY_ACCENTS.CPU;

  return (
    <div
      className={`relative w-full h-full flex items-center justify-center rounded-xl bg-gradient-to-br ${palette.bg} overflow-hidden ${className}`}
    >
      {/* Sutil patrón técnico de fondo */}
      <div
        className="absolute inset-0 opacity-[0.06]"
        style={{
          backgroundImage:
            'radial-gradient(circle at 1px 1px, #0e1b4d 1px, transparent 0)',
          backgroundSize: '14px 14px',
        }}
      />

      {/* Marca de agua discreta */}
      {brand && (
        <span className="absolute bottom-2 right-2.5 text-[10px] font-bold uppercase tracking-widest text-[#0e1b4d]/40">
          {brand}
        </span>
      )}

      {/* Ilustración vectorial limpia por categoría de hardware */}
      <svg
        viewBox="0 0 120 96"
        className="relative z-10 w-16 h-13 sm:w-24 sm:h-20 mt-4 sm:mt-2 drop-shadow-xs"
        aria-hidden="true"
      >
        {category === 'CPU' && (
          <g>
            <rect x="26" y="14" width="68" height="68" rx="10" fill="#ffffff" stroke="#0e1b4d" strokeWidth="3" />
            <rect x="38" y="26" width="44" height="44" rx="6" fill="#005bd3" />
            <rect x="47" y="35" width="26" height="26" rx="3" fill="#eff0f5" />
            <path d="M40 8V14M52 8V14M68 8V14M80 8V14M40 82V88M52 82V88M68 82V88M80 82V88M20 28H26M20 42H26M20 56H26M20 70H26M94 28H100M94 42H100M94 56H100M94 70H100" stroke="#0e1b4d" strokeWidth="2.5" strokeLinecap="round" />
          </g>
        )}

        {category === 'GPU' && (
          <g>
            <rect x="14" y="24" width="92" height="48" rx="8" fill="#0e1b4d" />
            <rect x="18" y="28" width="84" height="40" rx="5" fill="#ffffff" />
            <circle cx="42" cy="48" r="14" fill="#005bd3" fillOpacity="0.14" stroke="#005bd3" strokeWidth="2.5" />
            <circle cx="42" cy="48" r="4" fill="#0e1b4d" />
            <circle cx="78" cy="48" r="14" fill="#e32402" fillOpacity="0.14" stroke="#e32402" strokeWidth="2.5" />
            <circle cx="78" cy="48" r="4" fill="#0e1b4d" />
            <rect x="28" y="72" width="48" height="6" rx="2" fill="#4770db" />
          </g>
        )}

        {category === 'MOTHERBOARD' && (
          <g>
            <rect x="24" y="10" width="72" height="76" rx="8" fill="#ffffff" stroke="#0e1b4d" strokeWidth="3" />
            <rect x="36" y="22" width="28" height="28" rx="4" fill="#005bd3" fillOpacity="0.18" stroke="#005bd3" strokeWidth="2" />
            <rect x="72" y="20" width="4" height="32" rx="1" fill="#0e1b4d" />
            <rect x="80" y="20" width="4" height="32" rx="1" fill="#4770db" />
            <rect x="34" y="60" width="46" height="6" rx="2" fill="#0e1b4d" />
            <rect x="34" y="72" width="32" height="5" rx="2" fill="#e32402" />
          </g>
        )}

        {category === 'RAM' && (
          <g>
            <rect x="20" y="22" width="80" height="20" rx="4" fill="#0e1b4d" />
            <rect x="24" y="20" width="72" height="6" rx="2" fill="#005bd3" />
            <rect x="20" y="50" width="80" height="20" rx="4" fill="#ffffff" stroke="#0e1b4d" strokeWidth="2.5" />
            <rect x="24" y="48" width="72" height="6" rx="2" fill="#4770db" />
            <rect x="28" y="42" width="64" height="4" fill="#e32402" />
            <rect x="28" y="70" width="64" height="4" fill="#005bd3" />
          </g>
        )}

        {category === 'STORAGE' && (
          <g>
            <rect x="18" y="30" width="84" height="36" rx="6" fill="#ffffff" stroke="#0e1b4d" strokeWidth="3" />
            <rect x="28" y="37" width="40" height="22" rx="3" fill="#005bd3" />
            <rect x="74" y="37" width="18" height="22" rx="3" fill="#0e1b4d" />
            <path d="M18 42H12M18 54H12" stroke="#4770db" strokeWidth="4" strokeLinecap="round" />
          </g>
        )}

        {category === 'PSU' && (
          <g>
            <rect x="22" y="18" width="76" height="60" rx="8" fill="#ffffff" stroke="#0e1b4d" strokeWidth="3" />
            <circle cx="54" cy="48" r="19" fill="#eff0f5" stroke="#005bd3" strokeWidth="2.5" />
            <circle cx="54" cy="48" r="5" fill="#0e1b4d" />
            <path d="M84 32L78 46H88L82 60" stroke="#e32402" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          </g>
        )}

        {category === 'CASE' && (
          <g>
            <rect x="30" y="10" width="60" height="76" rx="8" fill="#ffffff" stroke="#0e1b4d" strokeWidth="3" />
            <rect x="37" y="18" width="32" height="54" rx="4" fill="#eff0f5" stroke="#4770db" strokeWidth="2" />
            <circle cx="79" cy="28" r="4" fill="#005bd3" />
            <circle cx="79" cy="42" r="4" fill="#4770db" />
            <circle cx="79" cy="56" r="4" fill="#e32402" />
          </g>
        )}

        {category === 'COOLER' && (
          <g>
            <rect x="24" y="14" width="72" height="68" rx="10" fill="#ffffff" stroke="#0e1b4d" strokeWidth="3" />
            <circle cx="60" cy="48" r="22" fill="#eff0f5" stroke="#005bd3" strokeWidth="3" />
            <path d="M60 28C65 36 65 42 60 48C55 42 55 36 60 28ZM60 68C55 60 55 54 60 48C65 54 65 60 60 68ZM40 48C48 43 54 43 60 48C54 53 48 53 40 48ZM80 48C72 53 66 53 60 48C66 43 72 43 80 48Z" fill="#005bd3" />
            <circle cx="60" cy="48" r="4" fill="#0e1b4d" />
          </g>
        )}

        {(category === 'MONITOR' || category === 'LAPTOP' || category === 'PERIPHERAL' || category === 'SERVICE') && (
          <g>
            <rect x="20" y="18" width="80" height="50" rx="8" fill="#ffffff" stroke="#0e1b4d" strokeWidth="3" />
            <rect x="28" y="25" width="64" height="36" rx="4" fill="#005bd3" fillOpacity="0.14" />
            <path d="M46 76H74M60 68V76" stroke="#0e1b4d" strokeWidth="3.5" strokeLinecap="round" />
            <circle cx="60" cy="43" r="9" fill="#005bd3" />
          </g>
        )}
      </svg>
    </div>
  );
}
