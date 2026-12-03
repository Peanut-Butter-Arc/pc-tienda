'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Package,
  Shield,
  ShoppingBag,
  Truck,
} from 'lucide-react';
import { useCart } from '@/components/cart/cart-context';
import { ProductArtwork } from '@/components/brand/product-artwork';
import { RealtimeBadge } from '@/components/realtime/realtime-badge';
import { useRealtimeAvailability } from '@/components/realtime/use-realtime';
import type { MasterProductDTO } from '@/lib/contracts';
import { formatMoneyCents } from '@/lib/format';

export function ProductDetailClient({ initialProduct }: { initialProduct: MasterProductDTO }) {
  const { products, connectionState } = useRealtimeAvailability([initialProduct]);
  const product = products[0] ?? initialProduct;
  const { addItem } = useCart();
  const [qty, setQty] = useState(1);
  const [added, setAdded] = useState(false);

  const maxOrderable = Math.max(
    1,
    product.localAvailableQty > 0 ? product.localAvailableQty : product.dropshipAvailableQty
  );

  function handleAddToCart() {
    addItem(product.id, qty);
    setAdded(true);
    setTimeout(() => setAdded(false), 1600);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/#catalogo"
          className="inline-flex items-center gap-1.5 rounded-full bg-white border border-[#0e1b4d]/15 px-4 py-2 text-xs sm:text-sm font-bold text-[#0e1b4d] hover:border-[#005bd3] hover:text-[#005bd3] transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          Volver al cat&aacute;logo
        </Link>
        <RealtimeBadge state={connectionState} label="Disponibilidad en vivo" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-6">
          <div className="rounded-[20px] border border-[#0e1b4d]/10 bg-white p-5 sm:p-7 shadow-xs space-y-5">
            <div className="aspect-[4/3] sm:aspect-[16/10] w-full rounded-2xl bg-white border border-[#0e1b4d]/10 overflow-hidden">
              <ProductArtwork
                category={product.category}
                brand={product.brand}
                imageUrl={product.imageUrl}
                alt={product.name}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-full bg-[#005bd3]/10 px-3 py-1 font-bold text-[#005bd3]">
                {product.category}
              </span>
              <span className="rounded-full bg-[#eff0f5] px-3 py-1 font-semibold text-[#0e1b4d]">
                Marca: {product.brand}
              </span>
              <span className="rounded-full bg-[#eff0f5] px-3 py-1 font-mono text-[#0e1b4d]/75">
                MPN: {product.mpn}
              </span>
            </div>

            <h1 className="font-heading text-2xl sm:text-3xl font-extrabold text-[#0e1b4d] leading-tight">
              {product.name}
            </h1>
            <p className="text-sm sm:text-base text-[#0e1b4d]/75 leading-relaxed">
              {product.descriptionSafe}
            </p>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1 text-xs">
              <div className="rounded-2xl bg-[#eff0f5] p-3">
                <div className="text-[#0e1b4d]/60">EAN / UPC</div>
                <div className="font-mono font-bold text-[#0e1b4d] mt-0.5 break-all">
                  {product.ean ?? 'N/A'}
                </div>
              </div>
              <div className="rounded-2xl bg-[#eff0f5] p-3">
                <div className="text-[#0e1b4d]/60">C&oacute;digo SAT (CFDI)</div>
                <div className="font-mono font-bold text-[#0e1b4d] mt-0.5">
                  {product.satCode}
                </div>
              </div>
              <div className="rounded-2xl bg-[#eff0f5] p-3">
                <div className="text-[#0e1b4d]/60">Garant&iacute;a</div>
                <div className="font-bold text-[#0e1b4d] mt-0.5">
                  {product.warrantyMonths} meses (Serial)
                </div>
              </div>
              <div className="rounded-2xl bg-[#eff0f5] p-3">
                <div className="text-[#0e1b4d]/60">Peso volum&eacute;trico</div>
                <div className="font-bold text-[#0e1b4d] mt-0.5">{product.weightKg} kg</div>
              </div>
            </div>
          </div>

          <div className="rounded-[20px] border border-[#0e1b4d]/10 bg-white p-5 sm:p-6 shadow-xs space-y-4">
            <h2 className="font-heading text-base sm:text-lg font-bold text-[#0e1b4d]">
              Especificaciones T&eacute;cnicas para PC Builder
            </h2>
            {(() => {
              const hiddenSpecKeys = new Set([
                'isLaptopRam',
                'isCaseFanOnly',
                'isExternalStorage',
              ]);
              const specLabelMap: Record<string, string> = {
                socket: 'Socket',
                ramType: 'Tipo RAM',
                chipset: 'Chipset',
                tdpWatts: 'TDP (W)',
                recommendedPsuWatts: 'Fuente recomendada (W)',
                wattage: 'Potencia (W)',
                psuWattage: 'Potencia PSU (W)',
                supportedSockets: 'Sockets compatibles',
                formFactor: 'Factor de forma',
                supportedFormFactors: 'Formatos compatibles',
                ramSlots: 'Ranuras RAM',
                maxRamGb: 'RAM Máxima (GB)',
                ramSpeedMhz: 'Velocidad (MHz)',
                ramModulesCount: 'Módulos',
                storageInterface: 'Interfaz',
                capacityGb: 'Capacidad (GB)',
                maxGpuLengthMm: 'Largo máximo GPU (mm)',
                gpuLengthMm: 'Largo GPU (mm)',
                gpuChipset: 'GPU Chipset',
                vramGb: 'VRAM (GB)',
                hasIntegratedGraphics: 'Gráficos integrados',
              };
              const visibleSpecs = Object.entries(product.specs).filter(
                ([key, value]) => !hiddenSpecKeys.has(key) && value !== undefined && value !== null,
              );
              if (visibleSpecs.length === 0) {
                return (
                  <p className="text-xs text-[#0e1b4d]/65">
                    Este art&iacute;culo es un componente o perif&eacute;rico general de CT Internacional sin restricciones de socket o formato.
                  </p>
                );
              }
              return (
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                  {visibleSpecs.map(([key, value]) => (
                    <div
                      key={key}
                      className="flex items-center justify-between gap-2 rounded-2xl bg-[#eff0f5] px-4 py-2.5"
                    >
                      <dt className="text-[#0e1b4d]/65 font-mono text-xs">
                        {specLabelMap[key] ?? key}
                      </dt>
                      <dd className="font-bold text-[#0e1b4d] text-right">
                        {typeof value === 'boolean'
                          ? value
                            ? 'Sí'
                            : 'No'
                          : Array.isArray(value)
                            ? value.join(', ')
                            : String(value)}
                      </dd>
                    </div>
                  ))}
                </dl>
              );
            })()}
          </div>
        </div>

        <div className="lg:col-span-5 lg:sticky lg:top-28 space-y-5">
          <div className="rounded-[20px] border border-[#0e1b4d]/10 bg-white p-5 sm:p-6 shadow-xs space-y-5">
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-[#005bd3]">
                Precio oficial MXN
              </div>
              <div className="font-heading text-3xl font-extrabold text-[#0e1b4d] tabular-nums mt-1">
                {formatMoneyCents(product.retailPriceCents)}
              </div>
              <div className="text-xs text-[#0e1b4d]/65 mt-1">
                IVA 16% incluido &middot; Protecci&oacute;n de margen verificada en servidor
              </div>
            </div>

            <div className="space-y-2.5 rounded-2xl bg-[#eff0f5] p-4 text-sm">
              {product.localAvailableQty > 0 ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#0e1b4d]">
                    <Package className="h-4 w-4 text-emerald-600 shrink-0" />
                    Bodega Local Tienda
                  </span>
                  <span className="font-extrabold tabular-nums text-[#0e1b4d] text-right">
                    {product.localAvailableQty} disp.{' '}
                    <span className="text-xs font-normal text-[#0e1b4d]/60">
                      (reservado: {product.localStockReserved})
                    </span>
                  </span>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#0e1b4d]">
                    <Package className="h-4 w-4 text-amber-600 shrink-0" />
                    Inventario F&iacute;sico Local
                  </span>
                  <span className="text-xs font-bold text-[#0e1b4d]/75 text-right">
                    Sin stock f&iacute;sico propio &middot; Env&iacute;o directo CT
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[#0e1b4d]">
                  <Truck className="h-4 w-4 text-[#005bd3] shrink-0" />
                  Existencia Real CT Internacional
                </span>
                <span className="font-extrabold tabular-nums text-[#0e1b4d]">
                  {product.dropshipAvailableQty} disp.
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs font-bold text-[#0e1b4d]">
                <span>Almacenes CT Disponibles (con colch&oacute;n R-DROP-03)</span>
                {product.offers.length > 0 && (
                  <span className="font-mono text-[11px] text-[#005bd3]">
                    {product.offers.length} sucursales
                  </span>
                )}
              </div>
              {product.offers.length === 0 ? (
                <div className="rounded-2xl border border-[#0e1b4d]/10 bg-[#eff0f5] p-3 text-xs text-[#0e1b4d]/70">
                  Sin existencias actuales reportadas en sucursales CT Internacional.
                </div>
              ) : (
                <div className="space-y-2">
                  {product.offers.slice(0, 10).map((offer) => (
                    <div
                      key={offer.offerId}
                      className="rounded-2xl border border-[#0e1b4d]/10 bg-white p-3 text-xs flex flex-wrap items-center justify-between gap-2"
                    >
                      <div>
                        <div className="font-bold text-[#0e1b4d]">{offer.warehouseLabel}</div>
                        <div className="text-[#0e1b4d]/65">
                          SKU: {offer.supplierSku} &middot; ETA {offer.etaDays} d&iacute;as &middot;
                          Env&iacute;o est. {formatMoneyCents(offer.estimatedShippingCents)}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-bold text-[#0e1b4d] tabular-nums">
                          {offer.availableStock} vendibles
                        </div>
                        <div className="text-[11px] text-[#0e1b4d]/55">
                          ({offer.stockRaw} raw - {offer.safetyBuffer} buffer)
                        </div>
                      </div>
                    </div>
                  ))}
                  {product.offers.length > 10 && (
                    <div className="rounded-2xl bg-[#eff0f5] px-3 py-2 text-center text-[11px] font-semibold text-[#0e1b4d]/75">
                      + {product.offers.length - 10} sucursales CT adicionales con stock en red nacional
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 pt-2">
              <div className="flex items-center justify-between sm:justify-start gap-3">
                <label htmlFor="qty-input" className="text-sm font-bold text-[#0e1b4d]">
                  Cantidad:
                </label>
                <input
                  id="qty-input"
                  type="number"
                  min={1}
                  max={Math.min(10, maxOrderable)}
                  value={qty}
                  onChange={(e) => setQty(Math.max(1, Number(e.target.value) || 1))}
                  className="w-24 rounded-full border border-[#0e1b4d]/20 bg-[#eff0f5] px-4 py-2.5 text-center text-sm font-bold tabular-nums text-[#0e1b4d]"
                />
              </div>
              <button
                type="button"
                disabled={!product.isSellable}
                onClick={handleAddToCart}
                className={`flex-1 inline-flex items-center justify-center gap-2 rounded-full px-5 py-3 text-sm font-bold transition-colors ${
                  !product.isSellable
                    ? 'bg-[#eff0f5] text-[#0e1b4d]/40 cursor-not-allowed'
                    : added
                      ? 'bg-emerald-600 text-white'
                      : 'bg-[#005bd3] text-white hover:bg-[#4770db]'
                }`}
              >
                {added ? <CheckCircle2 className="h-4 w-4" /> : <ShoppingBag className="h-4 w-4" />}
                {!product.isSellable
                  ? 'No disponible'
                  : added
                    ? 'Agregado al carrito'
                    : 'Agregar al carrito'}
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs text-[#0e1b4d]/65 pt-1">
              <Shield className="h-4 w-4 text-[#005bd3] shrink-0" />
              <span>
                Trazabilidad obligatoria por n&uacute;mero de serie en GPU, CPU, Motherboard y
                Laptop (R-REP-03).
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
