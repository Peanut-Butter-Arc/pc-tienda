'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Filter,
  MapPin,
  PackageCheck,
  Pause,
  Play,
  Search,
  ShieldCheck,
  ShoppingBag,
  Truck,
  Wrench,
} from 'lucide-react';
import { useCart } from '@/components/cart/cart-context';
import { ProductArtwork } from '@/components/brand/product-artwork';
import { RealtimeBadge } from '@/components/realtime/realtime-badge';
import { useRealtimeAvailability } from '@/components/realtime/use-realtime';
import type { MasterProductDTO, ProductCategory } from '@/lib/contracts';
import type { CatalogFacetsDTO } from '@/lib/ct-catalog-query';
import { formatMoneyCents } from '@/lib/format';

type StoreCategoryTab = 'ALL' | 'PC_PARTS' | ProductCategory;

const CATEGORY_LABELS: Array<{ key: StoreCategoryTab; label: string }> = [
  { key: 'ALL', label: 'Todo CT' },
  { key: 'PC_PARTS', label: 'Armar PC (Piezas)' },
  { key: 'CPU', label: 'Procesadores' },
  { key: 'MOTHERBOARD', label: 'Tarjetas Madre' },
  { key: 'RAM', label: 'Memorias RAM' },
  { key: 'GPU', label: 'Tarjetas de Video' },
  { key: 'STORAGE', label: 'Almacenamiento' },
  { key: 'PSU', label: 'Fuentes' },
  { key: 'CASE', label: 'Gabinetes' },
  { key: 'COOLER', label: 'Enfriamiento' },
  { key: 'MONITOR', label: 'Monitores' },
  { key: 'LAPTOP', label: 'Laptops' },
  { key: 'PERIPHERAL', label: 'Periféricos' },
];

interface HeroSlide {
  id: string;
  eyebrow: string;
  title: string;
  description: string;
  ctaLabel: string;
  ctaHref: string;
  scheme: 'white' | 'blue';
  imageSrc: string;
  imageAlt: string;
}

const HERO_SLIDES: HeroSlide[] = [
  {
    id: 'catalog',
    eyebrow: 'Catálogo Oficial CT Internacional en Vivo',
    title: 'Hardware Real Sin Intermediarios',
    description:
      'Operamos 100% con inventario real conectado a CT Internacional (Oaxaca 27A y más de 40 sucursales en México). Precios en MXN con IVA incluido.',
    ctaLabel: 'Explorar Catálogo',
    ctaHref: '#catalogo',
    scheme: 'white',
    imageSrc: '/images/pctienda/hero-slide-1.webp',
    imageAlt: 'PC Tienda y Reparación — Hardware conectado en vivo a CT Internacional',
  },
  {
    id: 'builder',
    eyebrow: 'Armado a la Medida con Stock Real',
    title: 'Arma tu PC sin errores',
    description:
      'Filtra procesadores, tarjetas madre, RAM, almacenamiento, fuentes y gabinetes reales de CT validando compatibilidad eléctrica y física al instante.',
    ctaLabel: 'Abrir PC Builder',
    ctaHref: '/armar-pc',
    scheme: 'white',
    imageSrc: '/images/pctienda/hero-slide-2.webp',
    imageAlt: 'Configurador PC Builder con piezas reales de CT Internacional',
  },
  {
    id: 'workshop',
    eyebrow: 'Servicio Técnico Especializado',
    title: 'Taller de Reparación Certificado',
    description:
      'Diagnóstico con evidencia fotográfica al ingreso, seguimiento en vivo y aprobación segura por código OTP.',
    ctaLabel: 'Ir al Taller',
    ctaHref: '/reparaciones',
    scheme: 'blue',
    imageSrc: '/images/pctienda/hero-slide-3.webp',
    imageAlt: 'Fachada oficial de PC Tienda y Reparación',
  },
  {
    id: 'branches',
    eyebrow: 'Oaxaca y Envíos a Todo México',
    title: 'Despacho CT Oaxaca (27A) y Nacional',
    description:
      'Sin inventarios ficticios: filtramos existencias verificadas directamente en almacén CT Oaxaca y centros nacionales de distribución.',
    ctaLabel: 'Ver Sucursales y Taller',
    ctaHref: '#sucursales',
    scheme: 'blue',
    imageSrc: '/images/pctienda/hero-slide-4.webp',
    imageAlt: 'PC Tienda y Reparación — Atención técnica y envíos CT',
  },
];

const MULTIROW_CARDS: Array<{
  id: string;
  eyebrow: string;
  title: string;
  description: string;
  ctaLabel: string;
  ctaHref: string;
  imageSrc: string;
  imageAlt: string;
  icon: 'cpu' | 'wrench' | 'shield';
  imageRight?: boolean;
}> = [
  {
    id: 'builder',
    eyebrow: 'Componentes Verificados para Armado',
    title: 'PC Builder Conectado a CT en Vivo',
    description:
      'Filtra por socket (AM4, AM5, LGA1700, LGA1851), DDR4/DDR5, potencia de fuente y formato de gabinete usando únicamente stock real vendible en CT.',
    ctaLabel: 'Configurar mi PC',
    ctaHref: '/armar-pc',
    imageSrc: '/images/pctienda/multirow-mouse-teclado.webp',
    imageAlt: 'Configurador de PC y componentes CT Internacional',
    icon: 'cpu',
  },
  {
    id: 'workshop',
    eyebrow: 'Armado Profesional y Taller',
    title: 'Recepción Técnica y Pruebas en Banco',
    description:
      'Puedes solicitar que nuestro taller reciba tus componentes CT, los ensamble con gestión de cables y entregue reporte térmico firmado con código OTP.',
    ctaLabel: 'Ir al Portal de Taller',
    ctaHref: '/reparaciones',
    imageSrc: '/images/pctienda/multirow-tintas.webp',
    imageAlt: 'Taller certificado PC Tienda y Reparación',
    icon: 'wrench',
    imageRight: true,
  },
  {
    id: 'storage',
    eyebrow: 'Logística Transparente 100% Dropshipping',
    title: 'Stock Validado Antes de Cobrar',
    description:
      'Cada pedido valida existencia, tipo de cambio y precio en vivo contra CT Internacional antes de capturar tu pago y emitir factura CFDI 4.0.',
    ctaLabel: 'Revisar Carrito y Envíos',
    ctaHref: '/carrito',
    imageSrc: '/images/pctienda/multirow-memorias.webp',
    imageAlt: 'Almacenamiento SSD, memorias y logística CT Internacional',
    icon: 'shield',
  },
];

function AvailabilityPill({
  product,
  preferredWarehouse,
}: {
  product: MasterProductDTO;
  preferredWarehouse: string;
}) {
  if (!product.isSellable || product.availabilityStatus === 'KILL_SWITCHED') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-[#e32402]/10 border border-[#e32402]/25 px-2 py-0.5 text-[10px] sm:text-[11px] font-bold text-[#e32402]">
        <AlertTriangle className="h-3 w-3 shrink-0" />
        {product.availabilityStatus === 'KILL_SWITCHED' ? 'Pausado' : 'Agotado'}
      </span>
    );
  }
  const whOffer = product.offers.find(
    (o) =>
      o.warehouseCode.toUpperCase() === preferredWarehouse.toUpperCase() &&
      !o.isCircuitOpen &&
      !o.isKillSwitched &&
      o.availableStock > 0,
  );
  if (whOffer) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] sm:text-[11px] font-bold text-emerald-800">
        <PackageCheck className="h-3 w-3 shrink-0" />
        CT Oaxaca ({preferredWarehouse}): {whOffer.availableStock}
      </span>
    );
  }
  if (product.localAvailableQty > 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] sm:text-[11px] font-bold text-emerald-800">
        <PackageCheck className="h-3 w-3 shrink-0" />
        Local: {product.localAvailableQty}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-[#005bd3]/25 bg-[#005bd3]/10 px-2 py-0.5 text-[10px] sm:text-[11px] font-bold text-[#005bd3]">
      <Truck className="h-3 w-3 shrink-0" />
      CT Nacional: {product.dropshipAvailableQty}
    </span>
  );
}

export function StorefrontCatalogClient({
  initialProducts,
  initialTotalCount,
  initialTotalPages,
  initialPage,
  initialFacets,
  initialDropshippingEnabled,
  initialQuery = '',
}: {
  initialProducts: MasterProductDTO[];
  initialTotalCount?: number;
  initialTotalPages?: number;
  initialPage?: number;
  initialFacets?: CatalogFacetsDTO;
  initialDropshippingEnabled: boolean;
  initialQuery?: string;
}) {
  const { products, connectionState, lastPulseAt } = useRealtimeAvailability(initialProducts);
  const { addItem } = useCart();

  const [displayProducts, setDisplayProducts] = useState<MasterProductDTO[]>(initialProducts);
  const [totalCount, setTotalCount] = useState<number>(initialTotalCount ?? initialProducts.length);
  const [totalPages, setTotalPages] = useState<number>(initialTotalPages ?? 1);
  const [page, setPage] = useState<number>(initialPage ?? 1);
  const [facets, setFacets] = useState<CatalogFacetsDTO | undefined>(initialFacets);
  const [loadingCatalog, setLoadingCatalog] = useState(false);

  const [selectedCategory, setSelectedCategory] = useState<StoreCategoryTab>('ALL');
  const [query, setQuery] = useState(initialQuery);
  const [selectedSocket, setSelectedSocket] = useState('ALL');
  const [selectedRamType, setSelectedRamType] = useState('ALL');
  const [selectedBrand, setSelectedBrand] = useState('ALL');
  const [selectedSubcategory, setSelectedSubcategory] = useState('');
  const [selectedWarehouse, setSelectedWarehouse] = useState('ALL');
  const [sortBy, setSortBy] = useState<'featured' | 'price_asc' | 'price_desc' | 'stock_desc'>(
    'featured',
  );
  const [inStockOnly, setInStockOnly] = useState(true);

  const [justAddedId, setJustAddedId] = useState<string | null>(null);
  const [activeSlide, setActiveSlide] = useState(0);
  const [autoplayPaused, setAutoplayPaused] = useState(false);
  const didMountRef = useRef(false);

  const preferredWh = facets?.preferredWarehouse ?? '27A';

  useEffect(() => {
    setDisplayProducts(products);
  }, [products]);

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    if (autoplayPaused) return;
    const timer = setInterval(() => {
      setActiveSlide((prev) => (prev + 1) % HERO_SLIDES.length);
    }, 5000);
    return () => clearInterval(timer);
  }, [autoplayPaused]);

  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoadingCatalog(true);
      try {
        const sp = new URLSearchParams();
        sp.set('page', String(page));
        sp.set('pageSize', '24');
        sp.set('inStockOnly', String(inStockOnly));
        sp.set('sort', sortBy);
        if (selectedCategory !== 'ALL') sp.set('category', selectedCategory);
        if (query.trim()) sp.set('q', query.trim());
        if (selectedSocket !== 'ALL') sp.set('socket', selectedSocket);
        if (selectedRamType !== 'ALL') sp.set('ramType', selectedRamType);
        if (selectedBrand !== 'ALL') sp.set('brand', selectedBrand);
        if (selectedSubcategory) sp.set('ctSubcategory', selectedSubcategory);
        if (selectedWarehouse !== 'ALL') sp.set('warehouse', selectedWarehouse);

        const res = await fetch(`/api/catalog?${sp.toString()}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          products?: MasterProductDTO[];
          totalCount?: number;
          totalPages?: number;
          page?: number;
          facets?: CatalogFacetsDTO;
        };
        if (Array.isArray(data.products)) {
          setDisplayProducts(data.products);
          setTotalCount(data.totalCount ?? data.products.length);
          setTotalPages(data.totalPages ?? 1);
          if (data.page) setPage(data.page);
          if (data.facets) setFacets(data.facets);
        }
      } catch {
        // Ignora aborts al escribir rápido en buscador
      } finally {
        setLoadingCatalog(false);
      }
    }, 180);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    selectedCategory,
    query,
    selectedSocket,
    selectedRamType,
    selectedBrand,
    selectedSubcategory,
    selectedWarehouse,
    sortBy,
    inStockOnly,
    page,
  ]);

  function resetAllFilters() {
    setQuery('');
    setSelectedCategory('ALL');
    setSelectedSocket('ALL');
    setSelectedRamType('ALL');
    setSelectedBrand('ALL');
    setSelectedSubcategory('');
    setSelectedWarehouse('ALL');
    setSortBy('featured');
    setInStockOnly(true);
    setPage(1);
  }

  function handleAdd(productId: string) {
    addItem(productId, 1);
    setJustAddedId(productId);
    setTimeout(() => {
      setJustAddedId((curr) => (curr === productId ? null : curr));
    }, 1400);
  }

  const slide = HERO_SLIDES[activeSlide] ?? HERO_SLIDES[0]!;

  return (
    <div className="w-full">
      {/* 1. HERO SLIDESHOW */}
      <section aria-label="Promociones principales" className="w-full bg-white">
        <div className="relative w-full">
          <div className="relative w-full h-[230px] sm:h-auto sm:min-h-[410px] lg:min-h-[480px] overflow-hidden bg-[#0e1b4d]">
            <img
              src={slide.imageSrc}
              alt={slide.imageAlt}
              className="absolute inset-0 w-full h-full object-cover object-center"
            />
            <div className="hidden sm:block absolute inset-0 bg-gradient-to-r from-[#0e1b4d]/55 via-[#0e1b4d]/20 to-transparent pointer-events-none" />

            <div className="hidden sm:flex relative z-10 mx-auto max-w-[1260px] px-6 lg:px-8 py-10 lg:py-14 min-h-[410px] lg:min-h-[480px] items-center">
              <div
                key={slide.id}
                className={`max-w-md lg:max-w-lg rounded-[20px] p-6 md:p-8 shadow-2xl space-y-3.5 ${
                  slide.scheme === 'blue'
                    ? 'bg-[#005bd3] text-white'
                    : 'bg-white text-[#0e1b4d]'
                }`}
              >
                <div
                  className={`text-xs font-bold uppercase tracking-widest ${
                    slide.scheme === 'blue' ? 'text-white/85' : 'text-[#0e1b4d]/65'
                  }`}
                >
                  {slide.eyebrow}
                </div>
                <h1
                  className={`font-heading text-2xl md:text-4xl font-extrabold tracking-tight leading-tight ${
                    slide.scheme === 'blue' ? 'text-white' : 'text-[#005bd3]'
                  }`}
                >
                  {slide.title}
                </h1>
                <p
                  className={`text-sm md:text-base leading-relaxed ${
                    slide.scheme === 'blue' ? 'text-white/95' : 'text-[#0e1b4d]/80'
                  }`}
                >
                  {slide.description}
                </p>
                <div className="pt-1">
                  <Link
                    href={slide.ctaHref}
                    className={`inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-bold transition-transform hover:scale-[1.02] ${
                      slide.scheme === 'blue'
                        ? 'bg-white text-[#005bd3] hover:bg-[#eff0f5]'
                        : 'bg-[#005bd3] text-white hover:bg-[#4770db]'
                    }`}
                  >
                    {slide.ctaLabel}
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </div>
              </div>
            </div>
          </div>

          <div className="sm:hidden px-4 py-5 bg-white">
            <div
              key={`${slide.id}-mobile`}
              className={`rounded-[20px] p-5 space-y-3 shadow-sm ${
                slide.scheme === 'blue'
                  ? 'bg-[#005bd3] text-white'
                  : 'bg-[#eff0f5] text-[#0e1b4d]'
              }`}
            >
              <div
                className={`text-[11px] font-bold uppercase tracking-wider ${
                  slide.scheme === 'blue' ? 'text-white/85' : 'text-[#0e1b4d]/65'
                }`}
              >
                {slide.eyebrow}
              </div>
              <h1
                className={`font-heading text-2xl font-extrabold tracking-tight leading-tight ${
                  slide.scheme === 'blue' ? 'text-white' : 'text-[#005bd3]'
                }`}
              >
                {slide.title}
              </h1>
              <p
                className={`text-sm leading-relaxed ${
                  slide.scheme === 'blue' ? 'text-white/95' : 'text-[#0e1b4d]/80'
                }`}
              >
                {slide.description}
              </p>
              <div className="pt-1">
                <Link
                  href={slide.ctaHref}
                  className={`inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold ${
                    slide.scheme === 'blue'
                      ? 'bg-white text-[#005bd3]'
                      : 'bg-[#005bd3] text-white'
                  }`}
                >
                  {slide.ctaLabel}
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </div>
            </div>
          </div>

          <div className="border-y border-[#0e1b4d]/10 bg-white">
            <div className="mx-auto max-w-[1260px] px-4 py-2.5 flex items-center justify-center gap-3 sm:gap-4 text-[#0e1b4d]">
              <button
                type="button"
                aria-label="Diapositiva anterior"
                onClick={() =>
                  setActiveSlide((prev) => (prev - 1 + HERO_SLIDES.length) % HERO_SLIDES.length)
                }
                className="h-8 w-8 rounded-full flex items-center justify-center hover:bg-[#eff0f5] transition-colors"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>

              <div className="flex items-center gap-2">
                {HERO_SLIDES.map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    aria-label={`Ir a diapositiva ${idx + 1}: ${s.title}`}
                    onClick={() => setActiveSlide(idx)}
                    className={`h-2.5 rounded-full transition-all ${
                      idx === activeSlide
                        ? 'w-6 bg-[#0e1b4d]'
                        : 'w-2.5 border border-[#0e1b4d]/50 bg-transparent hover:bg-[#0e1b4d]/20'
                    }`}
                  />
                ))}
              </div>

              <button
                type="button"
                aria-label="Siguiente diapositiva"
                onClick={() => setActiveSlide((prev) => (prev + 1) % HERO_SLIDES.length)}
                className="h-8 w-8 rounded-full flex items-center justify-center hover:bg-[#eff0f5] transition-colors"
              >
                <ChevronRight className="h-4 w-4" />
              </button>

              <span className="h-4 w-px bg-[#0e1b4d]/15" aria-hidden="true" />

              <button
                type="button"
                aria-label={autoplayPaused ? 'Reanudar presentación' : 'Pausar presentación'}
                onClick={() => setAutoplayPaused((p) => !p)}
                className="h-8 w-8 rounded-full flex items-center justify-center hover:bg-[#eff0f5] transition-colors"
              >
                {autoplayPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 2. CATÁLOGO REAL CT INTERNACIONAL */}
      <section
        id="catalogo"
        className="mx-auto max-w-[1260px] px-4 sm:px-6 lg:px-8 py-8 sm:py-12 space-y-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div className="space-y-1">
            <h2 className="font-heading text-2xl sm:text-3xl font-extrabold tracking-tight text-[#0e1b4d]">
              Cat&aacute;logo Real CT Internacional
            </h2>
            <p className="text-xs sm:text-sm text-[#0e1b4d]/70">
              {facets ? (
                <>
                  <strong>{facets.totalSellableCount.toLocaleString('es-MX')}</strong> productos
                  vendibles ({facets.pcBuilderSellableCount} para armado de PC &middot;{' '}
                  {facets.oaxacaSellableCount} en CT Oaxaca {preferredWh}) &middot; Precios MXN IVA
                  incluido
                </>
              ) : (
                'Existencias CT Internacional en vivo · Precios MXN IVA incluido · Sin inventario local ficticio'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <RealtimeBadge state={connectionState} label="CT Live" />
            <Link
              href="/armar-pc"
              className="inline-flex items-center gap-1.5 rounded-full bg-[#0e1b4d] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#005bd3] transition-colors"
            >
              <Cpu className="h-3.5 w-3.5" />
              Abrir Armador PC
            </Link>
            {!initialDropshippingEnabled && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[#e32402]/10 border border-[#e32402]/25 px-3 py-1 text-xs font-bold text-[#e32402]">
                Kill-Switch Dropshipping Activo
              </span>
            )}
            {lastPulseAt && (
              <span className="text-[11px] text-[#0e1b4d]/60 hidden md:inline">
                Pulso: {new Date(lastPulseAt).toLocaleTimeString('es-MX')}
              </span>
            )}
          </div>
        </div>

        {/* Categorías principales */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1 lg:flex-wrap lg:overflow-visible">
          {CATEGORY_LABELS.map((cat) => (
            <button
              key={cat.key}
              type="button"
              onClick={() => {
                setSelectedCategory(cat.key);
                setSelectedSubcategory('');
                setPage(1);
              }}
              className={`whitespace-nowrap rounded-full px-4 py-2 text-xs font-bold transition-colors shrink-0 ${
                selectedCategory === cat.key
                  ? 'bg-[#005bd3] text-white shadow-xs'
                  : 'bg-white border border-[#0e1b4d]/15 text-[#0e1b4d] hover:border-[#005bd3] hover:text-[#005bd3]'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>

        {/* Barra de filtros técnicos y búsqueda */}
        <div className="rounded-[20px] bg-white border border-[#0e1b4d]/10 p-4 shadow-xs space-y-3">
          <div className="flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between">
            <div className="relative flex-1">
              <Search className="h-4 w-4 text-[#0e1b4d]/45 absolute left-4 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="Buscar producto, modelo, marca, MPN o clave CT (ej. Ryzen, B550, RTX, Kingston)..."
                className="w-full rounded-[26px] border border-[#0e1b4d]/20 bg-[#eff0f5]/60 pl-10 pr-4 py-2.5 text-sm text-[#0e1b4d] placeholder:text-[#0e1b4d]/45 focus:bg-white focus:border-[#005bd3] focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                aria-label="Filtrar por almacén CT"
                value={selectedWarehouse}
                onChange={(e) => {
                  setSelectedWarehouse(e.target.value);
                  setPage(1);
                }}
                className="rounded-full border border-[#0e1b4d]/20 bg-white px-3.5 py-2 font-semibold text-[#0e1b4d]"
              >
                <option value="ALL">Todo CT México</option>
                <option value={preferredWh}>Solo disponible en CT Oaxaca ({preferredWh})</option>
                <option value="35A">CT CDMX Azcapotzalco (35A)</option>
                <option value="13A">CT Guadalajara (13A)</option>
                <option value="24A">CT Monterrey (24A)</option>
                <option value="01A">CT Hermosillo (01A)</option>
              </select>

              <select
                aria-label="Ordenar productos"
                value={sortBy}
                onChange={(e) => {
                  setSortBy(
                    e.target.value as 'featured' | 'price_asc' | 'price_desc' | 'stock_desc',
                  );
                  setPage(1);
                }}
                className="rounded-full border border-[#0e1b4d]/20 bg-white px-3.5 py-2 font-semibold text-[#0e1b4d]"
              >
                <option value="featured">Destacados (Oaxaca + Armado PC)</option>
                <option value="price_asc">Menor precio</option>
                <option value="price_desc">Mayor precio</option>
                <option value="stock_desc">Mayor existencia CT</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs pt-1 border-t border-[#0e1b4d]/10">
            <span className="inline-flex items-center gap-1 font-bold text-[#0e1b4d]/70">
              <Filter className="h-3.5 w-3.5" />
              Filtros PC y Cat&aacute;logo:
            </span>

            <select
              aria-label="Filtrar por Socket"
              value={selectedSocket}
              onChange={(e) => {
                setSelectedSocket(e.target.value);
                setPage(1);
              }}
              className="rounded-full border border-[#0e1b4d]/15 bg-[#eff0f5] px-3 py-1.5 font-semibold text-[#0e1b4d]"
            >
              <option value="ALL">Socket: Todos</option>
              {(facets?.sockets ?? ['AM4', 'AM5', 'LGA1700', 'LGA1851']).map((sock) => (
                <option key={sock} value={sock}>
                  Socket {sock}
                </option>
              ))}
            </select>

            <select
              aria-label="Filtrar por tipo de RAM"
              value={selectedRamType}
              onChange={(e) => {
                setSelectedRamType(e.target.value);
                setPage(1);
              }}
              className="rounded-full border border-[#0e1b4d]/15 bg-[#eff0f5] px-3 py-1.5 font-semibold text-[#0e1b4d]"
            >
              <option value="ALL">Memoria: Todas</option>
              {(facets?.ramTypes ?? ['DDR4', 'DDR5']).map((rt) => (
                <option key={rt} value={rt}>
                  {rt}
                </option>
              ))}
            </select>

            <select
              aria-label="Filtrar por Marca"
              value={selectedBrand}
              onChange={(e) => {
                setSelectedBrand(e.target.value);
                setPage(1);
              }}
              className="max-w-[180px] rounded-full border border-[#0e1b4d]/15 bg-[#eff0f5] px-3 py-1.5 font-semibold text-[#0e1b4d]"
            >
              <option value="ALL">Marca: Todas</option>
              {(facets?.brands ?? []).map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>

            <select
              aria-label="Filtrar por subcategoría CT"
              value={selectedSubcategory}
              onChange={(e) => {
                setSelectedSubcategory(e.target.value);
                setPage(1);
              }}
              className="max-w-[230px] rounded-full border border-[#0e1b4d]/15 bg-[#eff0f5] px-3 py-1.5 font-semibold text-[#0e1b4d]"
            >
              <option value="">Subcategor&iacute;a CT: Todas</option>
              {(facets?.ctSubcategories ?? []).slice(0, 60).map((sub) => (
                <option key={sub.label} value={sub.label}>
                  {sub.label} ({sub.count})
                </option>
              ))}
            </select>

            <label className="inline-flex items-center gap-1.5 rounded-full border border-[#0e1b4d]/15 bg-[#eff0f5] px-3 py-1.5 font-semibold text-[#0e1b4d] cursor-pointer">
              <input
                type="checkbox"
                checked={inStockOnly}
                onChange={(e) => {
                  setInStockOnly(e.target.checked);
                  setPage(1);
                }}
                className="h-3.5 w-3.5 rounded text-[#005bd3]"
              />
              Solo disponibles ({facets?.totalSellableCount ?? totalCount})
            </label>

            <button
              type="button"
              onClick={resetAllFilters}
              className="ml-auto rounded-full px-3 py-1.5 font-bold text-[#005bd3] hover:bg-[#005bd3]/10"
            >
              Limpiar filtros
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#0e1b4d]/70">
          <span>
            {loadingCatalog
              ? 'Consultando catálogo CT...'
              : `Mostrando ${displayProducts.length} de ${totalCount.toLocaleString('es-MX')} resultados reales (Página ${page} de ${totalPages})`}
          </span>
          {facets?.syncedAtIso && (
            <span>
              Sincronizado CT: {new Date(facets.syncedAtIso).toLocaleString('es-MX')}
            </span>
          )}
        </div>

        {/* Grilla de productos */}
        {displayProducts.length === 0 ? (
          <div className="rounded-[20px] bg-white border border-[#0e1b4d]/10 p-8 text-center space-y-3">
            <p className="text-sm font-semibold text-[#0e1b4d]">
              No encontramos productos en CT Internacional con los filtros actuales.
            </p>
            <button
              type="button"
              onClick={resetAllFilters}
              className="rounded-full bg-[#005bd3] px-5 py-2 text-xs font-bold text-white"
            >
              Ver todo el cat&aacute;logo real CT
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-5 lg:gap-7">
            {displayProducts.map((product) => {
              const added = justAddedId === product.id;
              return (
                <article
                  key={product.id}
                  className="group rounded-[16px] border border-[#0e1b4d]/10 bg-white p-3 sm:p-4 shadow-xs hover:shadow-md transition-all flex flex-col justify-between gap-3"
                >
                  <div className="space-y-2.5 sm:space-y-3">
                    <Link
                      href={`/productos/${product.slug}`}
                      className="block relative aspect-[4/3] w-full overflow-hidden rounded-xl bg-white border border-[#0e1b4d]/10"
                    >
                      <ProductArtwork
                        category={product.category}
                        brand={product.brand}
                        imageUrl={product.imageUrl}
                        alt={product.name}
                      />
                    </Link>

                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-[#4770db]">
                          {product.brand} &middot; {product.ctSubcategory ?? product.category}
                        </span>
                        <AvailabilityPill
                          product={product}
                          preferredWarehouse={preferredWh}
                        />
                      </div>
                      <Link
                        href={`/productos/${product.slug}`}
                        className="font-heading text-xs sm:text-sm font-bold text-[#0e1b4d] hover:text-[#005bd3] leading-snug line-clamp-2 block"
                      >
                        {product.name}
                      </Link>
                      <p className="hidden sm:block text-[11px] text-[#0e1b4d]/55 font-mono">
                        {product.specs.ctSku ? `CT: ${product.specs.ctSku} · ` : ''}MPN: {product.mpn}
                      </p>
                    </div>

                    <div className="hidden sm:flex flex-wrap gap-1 text-[10px] font-medium text-[#0e1b4d]/75">
                      {product.specs.socket && (
                        <span className="rounded-full bg-[#eff0f5] px-2 py-0.5">
                          {product.specs.socket}
                        </span>
                      )}
                      {product.specs.ramType && (
                        <span className="rounded-full bg-[#eff0f5] px-2 py-0.5">
                          {product.specs.ramType}
                          {product.specs.isLaptopRam ? ' (Portátil/Srv)' : ''}
                        </span>
                      )}
                      {product.specs.formFactor && (
                        <span className="rounded-full bg-[#eff0f5] px-2 py-0.5">
                          {product.specs.formFactor}
                        </span>
                      )}
                      {product.specs.capacityGb && (
                        <span className="rounded-full bg-[#eff0f5] px-2 py-0.5">
                          {product.specs.capacityGb >= 1000
                            ? `${(product.specs.capacityGb / 1000).toFixed(product.specs.capacityGb % 1000 === 0 ? 0 : 1)} TB`
                            : `${product.specs.capacityGb} GB`}
                        </span>
                      )}
                      {product.specs.psuWattage && (
                        <span className="rounded-full bg-[#eff0f5] px-2 py-0.5">
                          {product.specs.psuWattage}W
                        </span>
                      )}
                      {product.specs.vramGb && (
                        <span className="rounded-full bg-[#eff0f5] px-2 py-0.5">
                          {product.specs.vramGb}GB VRAM
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="pt-2.5 border-t border-[#0e1b4d]/10 space-y-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-1">
                      <div>
                        <div className="text-sm sm:text-lg font-extrabold text-[#0e1b4d] tabular-nums">
                          {formatMoneyCents(product.retailPriceCents)}
                        </div>
                        <div className="text-[10px] sm:text-[11px] text-[#0e1b4d]/55">
                          IVA incluido
                        </div>
                      </div>
                      <Link
                        href={`/productos/${product.slug}`}
                        className="text-[11px] font-bold text-[#005bd3] hover:underline"
                      >
                        Ver ficha
                      </Link>
                    </div>

                    <button
                      type="button"
                      disabled={!product.isSellable}
                      onClick={() => handleAdd(product.id)}
                      className={`w-full inline-flex items-center justify-center gap-1.5 rounded-full px-2.5 sm:px-3 py-2 sm:py-2.5 text-xs sm:text-sm font-bold transition-colors ${
                        !product.isSellable
                          ? 'bg-[#eff0f5] text-[#0e1b4d]/40 border border-[#0e1b4d]/10 cursor-not-allowed'
                          : added
                            ? 'bg-emerald-600 text-white border border-emerald-600'
                            : 'bg-white text-[#0e1b4d] border border-[#0e1b4d] hover:bg-[#005bd3] hover:border-[#005bd3] hover:text-white'
                      }`}
                    >
                      <ShoppingBag className="h-3.5 w-3.5 sm:h-4 sm:w-4 shrink-0" />
                      {!product.isSellable ? (
                        <span>Agotado</span>
                      ) : added ? (
                        <span>Agregado ✓</span>
                      ) : (
                        <>
                          <span className="sm:hidden">Agregar</span>
                          <span className="hidden sm:inline">Agregar al carrito</span>
                        </>
                      )}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {/* Paginación */}
        {totalPages > 1 && (
          <div className="flex items-center justify-center gap-3 pt-4">
            <button
              type="button"
              disabled={page <= 1 || loadingCatalog}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-full border border-[#0e1b4d]/20 bg-white px-4 py-2 text-xs font-bold text-[#0e1b4d] hover:border-[#005bd3] disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" />
              Anterior
            </button>
            <span className="text-xs font-bold text-[#0e1b4d] tabular-nums">
              P&aacute;gina {page} de {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages || loadingCatalog}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded-full border border-[#0e1b4d]/20 bg-white px-4 py-2 text-xs font-bold text-[#0e1b4d] hover:border-[#005bd3] disabled:opacity-40"
            >
              Siguiente
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        )}
      </section>

      {/* 3. SECCIÓN MULTIROW */}
      <section className="w-full bg-[#005bd3] py-10 sm:py-16">
        <div className="mx-auto max-w-[1260px] px-4 sm:px-6 lg:px-8 space-y-6 sm:space-y-8">
          {MULTIROW_CARDS.map((card) => (
            <article
              key={card.id}
              className="rounded-[20px] bg-white overflow-hidden shadow-xl grid grid-cols-1 md:grid-cols-2 items-stretch"
            >
              <div
                className={`relative min-h-[240px] sm:min-h-[340px] w-full overflow-hidden bg-[#eff0f5] ${
                  card.imageRight ? 'md:order-2' : ''
                }`}
              >
                <img
                  src={card.imageSrc}
                  alt={card.imageAlt}
                  loading="lazy"
                  className="absolute inset-0 w-full h-full object-cover object-center"
                />
              </div>

              <div
                className={`p-6 sm:p-10 lg:p-12 space-y-4 text-[#0e1b4d] flex flex-col justify-center ${
                  card.imageRight ? 'md:order-1' : ''
                }`}
              >
                <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#005bd3]">
                  {card.icon === 'cpu' && <Cpu className="h-4 w-4" />}
                  {card.icon === 'wrench' && <Wrench className="h-4 w-4" />}
                  {card.icon === 'shield' && <ShieldCheck className="h-4 w-4" />}
                  {card.eyebrow}
                </span>
                <h2 className="font-heading text-2xl sm:text-3xl font-extrabold tracking-tight">
                  {card.title}
                </h2>
                <p className="text-sm sm:text-base text-[#0e1b4d]/75 leading-relaxed">
                  {card.description}
                </p>
                <div className="pt-1">
                  <Link
                    href={card.ctaHref}
                    className="inline-flex items-center gap-2 rounded-full bg-[#005bd3] px-6 py-3 text-sm font-bold text-white hover:bg-[#4770db] transition-colors"
                  >
                    {card.ctaLabel}
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* 4. BLOQUE DE CONFIANZA */}
      <section className="mx-auto max-w-[1260px] px-4 sm:px-6 lg:px-8 py-10 sm:py-12">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-6">
          <div className="rounded-[20px] bg-white border border-[#0e1b4d]/10 p-6 space-y-2 shadow-xs">
            <div className="h-10 w-10 rounded-full bg-[#005bd3]/10 text-[#005bd3] flex items-center justify-center">
              <MapPin className="h-5 w-5" />
            </div>
            <h3 className="font-heading text-base font-bold text-[#0e1b4d]">
              Atenci&oacute;n T&eacute;cnica y Despacho CT Oaxaca
            </h3>
            <p className="text-xs sm:text-sm text-[#0e1b4d]/75 leading-relaxed">
              Operaci&oacute;n 100% transparente sin stock ficticio: env&iacute;os directos desde
              CT Oaxaca (27A) y almacenes nacionales, m&aacute;s soporte de taller en Oaxaca.
            </p>
          </div>

          <div className="rounded-[20px] bg-white border border-[#0e1b4d]/10 p-6 space-y-2 shadow-xs">
            <div className="h-10 w-10 rounded-full bg-[#005bd3]/10 text-[#005bd3] flex items-center justify-center">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <h3 className="font-heading text-base font-bold text-[#0e1b4d]">
              Garant&iacute;a por N&uacute;mero de Serie
            </h3>
            <p className="text-xs sm:text-sm text-[#0e1b4d]/75 leading-relaxed">
              Todos tus componentes mayores y reparaciones quedan vinculados a su n&uacute;mero de
              serie para tr&aacute;mites RMA r&aacute;pidos y seguros.
            </p>
          </div>

          <div className="rounded-[20px] bg-white border border-[#0e1b4d]/10 p-6 space-y-2 shadow-xs">
            <div className="h-10 w-10 rounded-full bg-[#005bd3]/10 text-[#005bd3] flex items-center justify-center">
              <Truck className="h-5 w-5" />
            </div>
            <h3 className="font-heading text-base font-bold text-[#0e1b4d]">
              Pagos Flexibles en M&eacute;xico
            </h3>
            <p className="text-xs sm:text-sm text-[#0e1b4d]/75 leading-relaxed">
              Paga con tarjeta (3D Secure), transferencia SPEI o efectivo en OXXO y sigue tu orden
              sub-paquete por sub-paquete en tiempo real.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
