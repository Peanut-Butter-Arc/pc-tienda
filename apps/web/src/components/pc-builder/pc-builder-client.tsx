'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Filter,
  Search,
  ShoppingCart,
  Sparkles,
  Wrench,
  Zap,
} from 'lucide-react';
import { useCart } from '@/components/cart/cart-context';
import { ProductArtwork } from '@/components/brand/product-artwork';
import { RealtimeBadge } from '@/components/realtime/realtime-badge';
import { useRealtimeAvailability } from '@/components/realtime/use-realtime';
import type {
  CompatibilityReport,
  MasterProductDTO,
  ProductCategory,
} from '@/lib/contracts';
import {
  buildSuggestedCompatiblePc,
  getWarehouseSellableQty,
} from '@/lib/ct-catalog-query';
import { validatePcBuildCompatibility } from '@/lib/domain';
import { formatMoneyCents } from '@/lib/format';

const BUILD_SLOTS: Array<{
  category: ProductCategory;
  title: string;
  required: boolean;
}> = [
  { category: 'CPU', title: '1. Procesador (CPU)', required: true },
  { category: 'MOTHERBOARD', title: '2. Tarjeta Madre', required: true },
  { category: 'RAM', title: '3. Memoria RAM', required: true },
  { category: 'GPU', title: '4. Tarjeta Gráfica (GPU)', required: false },
  { category: 'STORAGE', title: '5. Almacenamiento (SSD / HDD)', required: true },
  { category: 'PSU', title: '6. Fuente de Poder (PSU)', required: true },
  { category: 'CASE', title: '7. Gabinete', required: true },
  { category: 'COOLER', title: '8. Disipador / Enfriamiento CPU', required: false },
];

export function PcBuilderClient({
  initialProducts,
  assemblyService,
  preferredWarehouse = '27A',
}: {
  initialProducts: MasterProductDTO[];
  assemblyService: MasterProductDTO | null;
  preferredWarehouse?: string;
}) {
  const router = useRouter();
  const { products, connectionState } = useRealtimeAvailability(initialProducts);
  const { addItems } = useCart();

  const [selectedBySlot, setSelectedBySlot] = useState<Partial<Record<ProductCategory, string>>>(
    {},
  );
  const [slotSearch, setSlotSearch] = useState<Partial<Record<ProductCategory, string>>>({});
  const [platformSocket, setPlatformSocket] = useState('ALL');
  const [ramGenFilter, setRamGenFilter] = useState('ALL');
  const [warehouseFilter, setWarehouseFilter] = useState('ALL');
  const [onlyCompatible, setOnlyCompatible] = useState(true);
  const [onlyDesktopParts, setOnlyDesktopParts] = useState(true);
  const [includeOutOfStock, setIncludeOutOfStock] = useState(false);

  const [includeAssembly, setIncludeAssembly] = useState(true);
  const [serverReport, setServerReport] = useState<CompatibilityReport | null>(null);
  const [validatingServer, setValidatingServer] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const availableSockets = useMemo(() => {
    const s = new Set<string>();
    for (const p of products) {
      if (p.specs.socket) s.add(p.specs.socket);
    }
    return Array.from(s).sort();
  }, [products]);

  const selectedComponents = useMemo(() => {
    const list: MasterProductDTO[] = [];
    for (const slot of BUILD_SLOTS) {
      const id = selectedBySlot[slot.category];
      if (!id) continue;
      const prod = products.find((p) => p.id === id);
      if (prod) list.push(prod);
    }
    return list;
  }, [selectedBySlot, products]);

  const selectedCpu = selectedComponents.find((c) => c.category === 'CPU');
  const selectedMb = selectedComponents.find((c) => c.category === 'MOTHERBOARD');
  const selectedRam = selectedComponents.find((c) => c.category === 'RAM');
  const selectedCase = selectedComponents.find((c) => c.category === 'CASE');
  const selectedGpu = selectedComponents.find((c) => c.category === 'GPU');

  const instantReport = useMemo(
    () =>
      validatePcBuildCompatibility(
        selectedComponents.map((p) => ({
          productId: p.id,
          name: p.name,
          category: p.category,
          specs: p.specs,
          retailPriceCents: p.retailPriceCents,
        })),
      ),
    [selectedComponents],
  );

  useEffect(() => {
    const ids = selectedComponents.map((c) => c.id);
    if (ids.length === 0) {
      setServerReport(null);
      return;
    }

    let cancelled = false;
    setValidatingServer(true);
    fetch('/api/pc-builder/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ componentIds: ids, includeAssembly }),
    })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as { report: CompatibilityReport };
        if (!cancelled) {
          setServerReport(data.report);
        }
      })
      .catch(() => {
        // Conserva instantReport como respaldo visual
      })
      .finally(() => {
        if (!cancelled) setValidatingServer(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedComponents, includeAssembly]);

  const activeReport = serverReport ?? instantReport;

  const componentsSubtotalCents = selectedComponents.reduce(
    (sum, p) => sum + p.retailPriceCents,
    0,
  );
  const assemblyCents = includeAssembly && assemblyService ? assemblyService.retailPriceCents : 0;
  const totalEstimatedCents = componentsSubtotalCents + assemblyCents;

  const selectedPsuWatts =
    selectedComponents.find((c) => c.category === 'PSU')?.specs.psuWattage ?? 0;

  function getFilteredOptionsForSlot(category: ProductCategory): MasterProductDTO[] {
    const q = (slotSearch[category] ?? '').trim().toLowerCase();
    const minNeededWatts =
      category === 'PSU' && selectedComponents.length > 0
        ? Math.max(
            (selectedCpu?.specs.tdpWatts ?? 65) + (selectedGpu?.specs.tdpWatts ?? 0) + 75,
            selectedGpu?.specs.recommendedPsuWatts ?? 0,
          )
        : 0;

    return products
      .filter((p) => {
        if (p.category !== category) return false;
        if (!includeOutOfStock && !p.isSellable) return false;

        if (onlyDesktopParts) {
          if (category === 'RAM' && p.specs.isLaptopRam) return false;
          if (category === 'COOLER' && p.specs.isCaseFanOnly) return false;
          if (category === 'STORAGE' && p.specs.isExternalStorage) return false;
        }

        if (warehouseFilter !== 'ALL' && getWarehouseSellableQty(p, warehouseFilter) <= 0) {
          return false;
        }

        if (platformSocket !== 'ALL') {
          if (
            (category === 'CPU' || category === 'MOTHERBOARD') &&
            p.specs.socket &&
            p.specs.socket !== platformSocket
          ) {
            return false;
          }
          if (
            category === 'COOLER' &&
            p.specs.supportedSockets &&
            !p.specs.supportedSockets.includes(platformSocket)
          ) {
            return false;
          }
        }

        if (ramGenFilter !== 'ALL') {
          if (
            (category === 'MOTHERBOARD' || category === 'RAM') &&
            p.specs.ramType &&
            p.specs.ramType !== ramGenFilter
          ) {
            return false;
          }
        }

        if (onlyCompatible) {
          if (category === 'MOTHERBOARD') {
            if (selectedCpu?.specs.socket && p.specs.socket && p.specs.socket !== selectedCpu.specs.socket) {
              return false;
            }
            if (selectedRam?.specs.ramType && p.specs.ramType && p.specs.ramType !== selectedRam.specs.ramType) {
              return false;
            }
            if (
              selectedCase?.specs.supportedFormFactors &&
              p.specs.formFactor &&
              !selectedCase.specs.supportedFormFactors.includes(p.specs.formFactor)
            ) {
              return false;
            }
          }
          if (category === 'CPU') {
            if (selectedMb?.specs.socket && p.specs.socket && p.specs.socket !== selectedMb.specs.socket) {
              return false;
            }
          }
          if (category === 'RAM') {
            if (selectedMb?.specs.ramType && p.specs.ramType && p.specs.ramType !== selectedMb.specs.ramType) {
              return false;
            }
          }
          if (category === 'CASE') {
            if (
              selectedMb?.specs.formFactor &&
              p.specs.supportedFormFactors &&
              !p.specs.supportedFormFactors.includes(selectedMb.specs.formFactor)
            ) {
              return false;
            }
          }
          if (category === 'PSU' && minNeededWatts > 0 && p.specs.psuWattage) {
            if (p.specs.psuWattage < minNeededWatts) {
              return false;
            }
          }
          if (category === 'COOLER' && selectedCpu?.specs.socket && p.specs.supportedSockets) {
            if (!p.specs.supportedSockets.includes(selectedCpu.specs.socket)) {
              return false;
            }
          }
        }

        if (q) {
          const hit =
            p.name.toLowerCase().includes(q) ||
            p.brand.toLowerCase().includes(q) ||
            p.mpn.toLowerCase().includes(q) ||
            (p.specs.ctSku ?? '').toLowerCase().includes(q);
          if (!hit) return false;
        }
        return true;
      })
      .sort((a, b) => a.retailPriceCents - b.retailPriceCents);
  }

  function suggestCompatibleRealBuild() {
    setErrorMessage(null);
    const pool =
      warehouseFilter !== 'ALL'
        ? products.filter((p) => getWarehouseSellableQty(p, warehouseFilter) > 0)
        : products;
    const suggested = buildSuggestedCompatiblePc(
      pool,
      platformSocket !== 'ALL' ? platformSocket : undefined,
    );
    if (Object.keys(suggested).length === 0) {
      setErrorMessage(
        'No se encontró una combinación completa con stock simultáneo bajo el filtro actual. Prueba ampliar a "Todo CT México" o cambiar el socket.',
      );
      return;
    }
    setSelectedBySlot(suggested);
  }

  async function handleAddBuildToCart() {
    setErrorMessage(null);
    const ids = selectedComponents.map((c) => c.id);
    if (ids.length === 0) {
      setErrorMessage('Selecciona al menos un componente para armar tu PC.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/pc-builder/add-to-cart', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ componentIds: ids, includeAssembly }),
      });

      const data = (await res.json()) as {
        items?: Array<{ productId: string; quantity: number; buildGroupId?: string }>;
        error?: { message: string };
      };

      if (!res.ok || !data.items) {
        setErrorMessage(data.error?.message ?? 'Error al validar el armado en el servidor.');
        return;
      }

      addItems(data.items);
      router.push('/carrito');
    } catch {
      setErrorMessage('No fue posible contactar al servidor de compatibilidad.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-[20px] border border-[#0e1b4d]/10 bg-white p-5 sm:p-6 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-[#005bd3]/10 px-3 py-1 text-xs font-bold text-[#005bd3]">
                <Cpu className="h-3.5 w-3.5" />
                Motor R-DROP-05 &middot; Datos Reales CT
              </span>
              <RealtimeBadge state={connectionState} label="Stock CT en vivo" />
            </div>
            <h1 className="font-heading text-xl sm:text-2xl lg:text-3xl font-extrabold text-[#0e1b4d]">
              Configurador PC Builder con Cat&aacute;logo Real CT
            </h1>
            <p className="text-xs sm:text-sm text-[#0e1b4d]/75">
              Filtra componentes reales de CT Internacional por socket, generaci&oacute;n RAM,
              factor de forma, almac&eacute;n Oaxaca ({preferredWarehouse}) o nacional y consumo
              el&eacute;ctrico. Sin stock ficticio.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={suggestCompatibleRealBuild}
              className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-4 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Sugerir Armado Compatible Real
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedBySlot({});
                setSlotSearch({});
                setErrorMessage(null);
              }}
              className="rounded-full border border-[#0e1b4d]/20 bg-white px-4 py-2 text-xs font-bold text-[#0e1b4d] hover:bg-[#eff0f5]"
            >
              Limpiar
            </button>
          </div>
        </div>

        {/* Filtros globales de armado */}
        <div className="pt-3 border-t border-[#0e1b4d]/10 flex flex-wrap items-center gap-2.5 text-xs">
          <span className="inline-flex items-center gap-1 font-bold text-[#0e1b4d]">
            <Filter className="h-3.5 w-3.5 text-[#005bd3]" />
            Filtros de Armado:
          </span>

          <select
            aria-label="Filtrar plataforma por socket"
            value={platformSocket}
            onChange={(e) => setPlatformSocket(e.target.value)}
            className="rounded-full border border-[#0e1b4d]/20 bg-[#eff0f5] px-3 py-1.5 font-semibold text-[#0e1b4d]"
          >
            <option value="ALL">Socket: Todos</option>
            {availableSockets.map((sock) => (
              <option key={sock} value={sock}>
                {sock}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar generación RAM"
            value={ramGenFilter}
            onChange={(e) => setRamGenFilter(e.target.value)}
            className="rounded-full border border-[#0e1b4d]/20 bg-[#eff0f5] px-3 py-1.5 font-semibold text-[#0e1b4d]"
          >
            <option value="ALL">Memoria: DDR4 / DDR5</option>
            <option value="DDR4">Solo DDR4</option>
            <option value="DDR5">Solo DDR5</option>
          </select>

          <select
            aria-label="Filtrar almacén CT para armado"
            value={warehouseFilter}
            onChange={(e) => setWarehouseFilter(e.target.value)}
            className="rounded-full border border-[#0e1b4d]/20 bg-[#eff0f5] px-3 py-1.5 font-semibold text-[#0e1b4d]"
          >
            <option value="ALL">Almac&eacute;n: Todo CT M&eacute;xico</option>
            <option value={preferredWarehouse}>Solo CT Oaxaca ({preferredWarehouse})</option>
            <option value="35A">CT CDMX Azcapotzalco (35A)</option>
            <option value="13A">CT Guadalajara (13A)</option>
            <option value="24A">CT Monterrey (24A)</option>
          </select>

          <label className="inline-flex items-center gap-1.5 rounded-full border border-[#0e1b4d]/15 bg-white px-3 py-1.5 font-semibold text-[#0e1b4d] cursor-pointer">
            <input
              type="checkbox"
              checked={onlyCompatible}
              onChange={(e) => setOnlyCompatible(e.target.checked)}
              className="h-3.5 w-3.5 rounded text-[#005bd3]"
            />
            Solo compatibles
          </label>

          <label className="inline-flex items-center gap-1.5 rounded-full border border-[#0e1b4d]/15 bg-white px-3 py-1.5 font-semibold text-[#0e1b4d] cursor-pointer">
            <input
              type="checkbox"
              checked={onlyDesktopParts}
              onChange={(e) => setOnlyDesktopParts(e.target.checked)}
              className="h-3.5 w-3.5 rounded text-[#005bd3]"
            />
            Solo piezas de escritorio
          </label>

          <label className="inline-flex items-center gap-1.5 rounded-full border border-[#0e1b4d]/15 bg-white px-3 py-1.5 font-semibold text-[#0e1b4d] cursor-pointer">
            <input
              type="checkbox"
              checked={includeOutOfStock}
              onChange={(e) => setIncludeOutOfStock(e.target.checked)}
              className="h-3.5 w-3.5 rounded text-[#005bd3]"
            />
            Mostrar agotados
          </label>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-3.5">
          {BUILD_SLOTS.map((slot) => {
            const options = getFilteredOptionsForSlot(slot.category);
            const selectedId = selectedBySlot[slot.category] ?? '';
            const selectedProd =
              products.find((o) => o.id === selectedId) ??
              options.find((o) => o.id === selectedId);
            const isRamMissingDdr5 =
              slot.category === 'RAM' &&
              onlyCompatible &&
              selectedMb?.specs.ramType === 'DDR5' &&
              options.length === 0;

            return (
              <div
                key={slot.category}
                className="rounded-[20px] border border-[#0e1b4d]/10 bg-white p-4 sm:p-5 shadow-xs space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor={`slot-${slot.category}`}
                    className="font-heading text-sm sm:text-base font-bold text-[#0e1b4d]"
                  >
                    {slot.title}{' '}
                    {slot.required && (
                      <span className="text-xs font-normal text-[#0e1b4d]/50">(Base)</span>
                    )}
                    <span className="ml-2 text-xs font-semibold text-[#005bd3]">
                      ({options.length} en CT)
                    </span>
                  </label>
                  {selectedProd && (
                    <span className="text-sm font-extrabold text-[#0e1b4d] tabular-nums">
                      {formatMoneyCents(selectedProd.retailPriceCents)}
                    </span>
                  )}
                </div>

                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-[#0e1b4d]/40 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    aria-label={`Buscar en ${slot.title}`}
                    value={slotSearch[slot.category] ?? ''}
                    onChange={(e) =>
                      setSlotSearch((prev) => ({ ...prev, [slot.category]: e.target.value }))
                    }
                    placeholder={`Filtrar ${slot.category.toLowerCase()} por modelo, marca o MPN...`}
                    className="w-full rounded-xl border border-[#0e1b4d]/15 bg-white pl-8 pr-3 py-1.5 text-xs text-[#0e1b4d] focus:border-[#005bd3] focus:outline-none"
                  />
                </div>

                <select
                  id={`slot-${slot.category}`}
                  value={selectedId}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSelectedBySlot((prev) => ({
                      ...prev,
                      [slot.category]: val || undefined,
                    }));
                  }}
                  className="w-full rounded-[16px] border border-[#0e1b4d]/20 bg-[#eff0f5] px-3.5 py-2.5 text-sm text-[#0e1b4d] focus:border-[#005bd3] focus:bg-white focus:outline-none"
                >
                  <option value="">-- Seleccionar {slot.category} --</option>
                  {options.map((opt) => {
                    const oaxQty = getWarehouseSellableQty(opt, preferredWarehouse);
                    const stockNote = !opt.isSellable
                      ? 'Agotado en CT'
                      : oaxQty > 0
                        ? `CT Oaxaca (${preferredWarehouse}): ${oaxQty} pzas`
                        : `CT Nacional: ${opt.dropshipAvailableQty} pzas`;
                    return (
                      <option key={opt.id} value={opt.id} disabled={!opt.isSellable}>
                        {opt.name} — {formatMoneyCents(opt.retailPriceCents)} ({stockNote})
                      </option>
                    );
                  })}
                </select>

                {isRamMissingDdr5 && (
                  <p className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                    Actualmente CT Internacional no reporta módulos UDIMM DDR5 de escritorio con
                    existencia vendible (solo DDR4 UDIMM o SO-DIMM portátil). Cambia plataforma a
                    AM4/LGA1700 DDR4 o desactiva el filtro si deseas revisar existencias.
                  </p>
                )}

                {selectedProd && (
                  <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-[#0e1b4d]/75 bg-[#eff0f5] rounded-xl p-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="h-10 w-10 rounded-lg bg-white border border-[#0e1b4d]/10 overflow-hidden shrink-0">
                        <ProductArtwork
                          category={selectedProd.category}
                          brand={selectedProd.brand}
                          imageUrl={selectedProd.imageUrl}
                          alt={selectedProd.name}
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="font-mono text-[11px] truncate">
                          {selectedProd.specs.ctSku ? `CT: ${selectedProd.specs.ctSku} · ` : ''}
                          MPN: {selectedProd.mpn}
                        </div>
                        <div className="flex flex-wrap gap-1 mt-0.5 text-[10px]">
                          {selectedProd.specs.socket && (
                            <span className="rounded bg-white px-1.5 py-0.5 font-semibold">
                              {selectedProd.specs.socket}
                            </span>
                          )}
                          {selectedProd.specs.ramType && (
                            <span className="rounded bg-white px-1.5 py-0.5 font-semibold">
                              {selectedProd.specs.ramType}
                            </span>
                          )}
                          {selectedProd.specs.formFactor && (
                            <span className="rounded bg-white px-1.5 py-0.5 font-semibold">
                              {selectedProd.specs.formFactor}
                            </span>
                          )}
                          {selectedProd.specs.psuWattage && (
                            <span className="rounded bg-white px-1.5 py-0.5 font-semibold">
                              {selectedProd.specs.psuWattage}W
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <span className="font-bold text-[#005bd3] shrink-0">
                      {getWarehouseSellableQty(selectedProd, preferredWarehouse) > 0
                        ? `CT Oaxaca ${preferredWarehouse}: ${getWarehouseSellableQty(selectedProd, preferredWarehouse)} disp.`
                        : `CT Nacional: ${selectedProd.dropshipAvailableQty} disp.`}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <aside className="lg:col-span-5 lg:sticky lg:top-28 space-y-4">
          <div className="rounded-[20px] border border-[#0e1b4d]/10 bg-white p-5 sm:p-6 shadow-xs space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-heading text-base sm:text-lg font-bold text-[#0e1b4d]">
                Diagn&oacute;stico de Compatibilidad
              </h2>
              <span className="text-[11px] font-semibold text-[#005bd3]">
                {validatingServer ? 'Verificando servidor...' : 'Validación dual UI + BFF'}
              </span>
            </div>

            <div className="rounded-2xl bg-[#eff0f5] p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-[#0e1b4d]">
                <span className="inline-flex items-center gap-1.5">
                  <Zap className="h-4 w-4 text-amber-500" />
                  Consumo Pico Estimado
                </span>
                <span className="tabular-nums font-extrabold">
                  {activeReport.estimatedPeakWattage}W / Rec. {activeReport.recommendedPsuWattage}W
                </span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-white overflow-hidden">
                <div
                  className={`h-full transition-all ${
                    selectedPsuWatts > 0 && selectedPsuWatts < activeReport.estimatedPeakWattage
                      ? 'bg-[#e32402]'
                      : selectedPsuWatts > 0 && selectedPsuWatts < activeReport.recommendedPsuWattage
                        ? 'bg-amber-500'
                        : 'bg-emerald-600'
                  }`}
                  style={{
                    width: `${Math.min(
                      100,
                      selectedPsuWatts > 0
                        ? Math.round((activeReport.estimatedPeakWattage / selectedPsuWatts) * 100)
                        : activeReport.estimatedPeakWattage > 0
                          ? 45
                          : 0,
                    )}%`,
                  }}
                />
              </div>
              <div className="text-[11px] text-[#0e1b4d]/65">
                {selectedPsuWatts > 0
                  ? `Fuente seleccionada: ${selectedPsuWatts}W`
                  : 'Selecciona una fuente de poder para validar margen eléctrico.'}
              </div>
            </div>

            {activeReport.blockers.length > 0 ? (
              <div className="space-y-2">
                {activeReport.blockers.map((issue) => (
                  <div
                    key={issue.code}
                    className="rounded-2xl border border-[#e32402]/25 bg-[#e32402]/10 p-3 text-xs text-[#e32402] flex items-start gap-2"
                  >
                    <AlertOctagon className="h-4 w-4 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-bold font-mono text-[11px]">{issue.code}</div>
                      <p className="mt-0.5">{issue.message}</p>
                    </div>
                  </div>
                ))}
              </div>
            ) : selectedComponents.length > 0 ? (
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>Sin conflictos cr&iacute;ticos de socket, memoria, dimensiones ni potencia.</span>
              </div>
            ) : null}

            {activeReport.warnings.length > 0 && (
              <div className="space-y-2">
                {activeReport.warnings.map((warn) => (
                  <div
                    key={warn.code}
                    className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2"
                  >
                    <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                    <div className="font-semibold">{warn.message}</div>
                  </div>
                ))}
              </div>
            )}

            <label className="flex items-start gap-3 rounded-2xl bg-[#eff0f5] p-3.5 cursor-pointer hover:bg-[#e4e7f2] transition-colors">
              <input
                type="checkbox"
                checked={includeAssembly}
                onChange={(e) => setIncludeAssembly(e.target.checked)}
                className="mt-1 h-4 w-4 rounded border-[#0e1b4d]/30 text-[#005bd3]"
              />
              <div className="flex-1 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-1 font-bold text-[#0e1b4d]">
                  <span className="inline-flex items-center gap-1.5">
                    <Wrench className="h-3.5 w-3.5 text-[#005bd3]" />
                    Armado Profesional + Stress Test 24h
                  </span>
                  <span className="tabular-nums">
                    {assemblyService ? formatMoneyCents(assemblyService.retailPriceCents) : '$999.00 MXN'}
                  </span>
                </div>
                <p className="text-[#0e1b4d]/70 mt-1">
                  Genera sub-orden de armado en taller al llegar las piezas de CT (<code>LOCAL_PC_ASSEMBLY</code>).
                </p>
              </div>
            </label>

            <div className="border-t border-[#0e1b4d]/10 pt-4 space-y-2 text-sm">
              <div className="flex justify-between text-[#0e1b4d]/75">
                <span>Componentes ({selectedComponents.length})</span>
                <span className="tabular-nums font-semibold">
                  {formatMoneyCents(componentsSubtotalCents)}
                </span>
              </div>
              {includeAssembly && (
                <div className="flex justify-between text-[#0e1b4d]/75">
                  <span>Servicio de armado y QA</span>
                  <span className="tabular-nums font-semibold">{formatMoneyCents(assemblyCents)}</span>
                </div>
              )}
              <div className="flex justify-between font-heading text-lg font-extrabold text-[#0e1b4d] pt-2 border-t border-[#0e1b4d]/10">
                <span>Total estimado</span>
                <span className="tabular-nums">{formatMoneyCents(totalEstimatedCents)}</span>
              </div>
            </div>

            {errorMessage && (
              <div className="rounded-2xl border border-[#e32402]/30 bg-[#e32402]/10 px-3 py-2 text-xs text-[#e32402]">
                {errorMessage}
              </div>
            )}

            <button
              type="button"
              disabled={!activeReport.compatible || selectedComponents.length === 0 || submitting}
              onClick={() => void handleAddBuildToCart()}
              className={`w-full inline-flex items-center justify-center gap-2 rounded-full px-5 py-3 text-sm font-bold transition-colors ${
                !activeReport.compatible || selectedComponents.length === 0
                  ? 'bg-[#eff0f5] text-[#0e1b4d]/40 cursor-not-allowed'
                  : 'bg-[#005bd3] text-white hover:bg-[#4770db]'
              }`}
            >
              <ShoppingCart className="h-4 w-4" />
              {submitting
                ? 'Validando en servidor...'
                : !activeReport.compatible
                  ? 'Corrige incompatibilidades para continuar'
                  : 'Validar y Agregar Armado al Carrito'}
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}
