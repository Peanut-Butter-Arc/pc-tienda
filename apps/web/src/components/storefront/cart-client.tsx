'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Cpu,
  Minus,
  Package,
  Plus,
  ShoppingCart,
  Trash2,
  Truck,
  Wrench,
} from 'lucide-react';
import { useCart } from '@/components/cart/cart-context';
import { ProductArtwork } from '@/components/brand/product-artwork';
import type { MasterProductDTO, SplitOrderPlanDTO } from '@/lib/contracts';
import { formatMoneyCents } from '@/lib/format';

export function CartClient({ catalog }: { catalog: MasterProductDTO[] }) {
  const { items, isHydrated, updateQuantity, removeItem, clearCart } = useCart();
  const [postalCode, setPostalCode] = useState('03100');
  const [fetchedProducts, setFetchedProducts] = useState<MasterProductDTO[]>([]);

  useEffect(() => {
    if (!isHydrated || items.length === 0) return;
    const knownIds = new Set([
      ...catalog.map((p) => p.id),
      ...fetchedProducts.map((p) => p.id),
    ]);
    const missingIds = Array.from(
      new Set(items.map((item) => item.productId).filter((id) => !knownIds.has(id))),
    );
    if (missingIds.length === 0) return;

    let cancelled = false;
    fetch(`/api/catalog?ids=${encodeURIComponent(missingIds.join(','))}&inStockOnly=false`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { products?: MasterProductDTO[] } | null) => {
        const loaded = data?.products;
        if (!cancelled && Array.isArray(loaded) && loaded.length > 0) {
          setFetchedProducts((prev) => {
            const byId = new Map(prev.map((p) => [p.id, p]));
            for (const p of loaded) byId.set(p.id, p);
            return Array.from(byId.values());
          });
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [isHydrated, items, catalog, fetchedProducts]);
  const [splitPlan, setSplitPlan] = useState<SplitOrderPlanDTO | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [loadingPlan, setLoadingPlan] = useState(false);

  const productMap = new Map<string, MasterProductDTO>();
  for (const p of catalog) productMap.set(p.id, p);
  for (const p of fetchedProducts) productMap.set(p.id, p);

  useEffect(() => {
    if (!isHydrated) return;
    if (items.length === 0) {
      setSplitPlan(null);
      setPlanError(null);
      return;
    }

    const cp = /^\d{5}$/.test(postalCode) ? postalCode : '03100';
    let cancelled = false;
    setLoadingPlan(true);

    fetch('/api/checkout/preview-plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items,
        shippingAddress: { postalCode: cp },
        includeAssembly: false,
      }),
    })
      .then(async (res) => {
        const data = (await res.json()) as {
          splitPlan?: SplitOrderPlanDTO;
          error?: { message: string };
        };
        if (cancelled) return;
        if (!res.ok || !data.splitPlan) {
          setPlanError(data.error?.message ?? 'No se pudo calcular el enrutamiento.');
          setSplitPlan(null);
        } else {
          setSplitPlan(data.splitPlan);
          setPlanError(null);
        }
      })
      .catch(() => {
        if (!cancelled) setPlanError('Error de red al calcular envíos divididos.');
      })
      .finally(() => {
        if (!cancelled) setLoadingPlan(false);
      });

    return () => {
      cancelled = true;
    };
  }, [items, postalCode, isHydrated]);

  if (!isHydrated) {
    return (
      <div className="rounded-[20px] border border-[#0e1b4d]/10 bg-white p-8 text-sm text-[#0e1b4d]/65">
        Cargando carrito...
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="rounded-[20px] border border-[#0e1b4d]/10 bg-white p-8 sm:p-12 text-center space-y-4">
        <div className="h-14 w-14 rounded-full bg-[#eff0f5] text-[#005bd3] flex items-center justify-center mx-auto">
          <ShoppingCart className="h-7 w-7" />
        </div>
        <h1 className="font-heading text-xl sm:text-2xl font-extrabold text-[#0e1b4d]">
          Tu carrito est&aacute; vac&iacute;o
        </h1>
        <p className="text-sm text-[#0e1b4d]/70 max-w-md mx-auto">
          Explora componentes con disponibilidad en tiempo real o arma una PC compatible desde
          cero.
        </p>
        <div className="flex flex-wrap justify-center gap-3 pt-2">
          <Link
            href="/#catalogo"
            className="rounded-full bg-[#005bd3] px-6 py-2.5 text-sm font-bold text-white hover:bg-[#4770db]"
          >
            Ver Cat&aacute;logo
          </Link>
          <Link
            href="/armar-pc"
            className="rounded-full border border-[#0e1b4d] bg-white px-6 py-2.5 text-sm font-bold text-[#0e1b4d] hover:bg-[#eff0f5]"
          >
            Ir a PC Builder
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-heading text-2xl sm:text-3xl font-extrabold text-[#0e1b4d]">
            Carrito H&iacute;brido
          </h1>
          <p className="text-xs sm:text-sm text-[#0e1b4d]/70">
            El navegador solo env&iacute;a IDs y cantidades; el servidor calcula precios y
            enrutamiento por almac&eacute;n (R-ARCH-03 / R-DROP-06).
          </p>
        </div>
        <button
          type="button"
          onClick={clearCart}
          className="rounded-full border border-[#e32402]/25 bg-white px-4 py-1.5 text-xs font-bold text-[#e32402] hover:bg-[#e32402]/10"
        >
          Vaciar carrito
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-3">
          {items.map((item) => {
            const prod = productMap.get(item.productId);
            if (!prod) return null;
            return (
              <div
                key={`${item.productId}-${item.buildGroupId ?? 'std'}`}
                className="rounded-[20px] border border-[#0e1b4d]/10 bg-white p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="flex items-start gap-3.5">
                  <div className="w-20 h-16 shrink-0 rounded-xl bg-white border border-[#0e1b4d]/10 overflow-hidden">
                    <ProductArtwork
                      category={prod.category}
                      brand={prod.brand}
                      imageUrl={prod.imageUrl}
                      alt={prod.name}
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-full bg-[#eff0f5] px-2.5 py-0.5 text-[10px] font-bold text-[#0e1b4d]">
                        {prod.category}
                      </span>
                      {item.buildGroupId && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#005bd3]/10 px-2.5 py-0.5 text-[10px] font-bold text-[#005bd3]">
                          <Cpu className="h-3 w-3" />
                          Armado {item.buildGroupId}
                        </span>
                      )}
                    </div>
                    <Link
                      href={`/productos/${prod.slug}`}
                      className="font-heading text-sm sm:text-base font-bold text-[#0e1b4d] hover:text-[#005bd3] block"
                    >
                      {prod.name}
                    </Link>
                    <div className="text-xs text-[#0e1b4d]/65 font-mono">
                      MPN: {prod.mpn} &middot; {formatMoneyCents(prod.retailPriceCents)}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-3 pt-2 sm:pt-0 border-t sm:border-t-0 border-[#0e1b4d]/10">
                  <div className="inline-flex items-center rounded-full border border-[#0e1b4d]/20 bg-[#eff0f5]">
                    <button
                      type="button"
                      onClick={() =>
                        updateQuantity(item.productId, item.quantity - 1, item.buildGroupId)
                      }
                      className="p-2.5 text-[#0e1b4d] hover:text-[#005bd3]"
                      aria-label="Disminuir cantidad"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span className="px-3 text-sm font-bold tabular-nums text-[#0e1b4d]">
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        updateQuantity(item.productId, item.quantity + 1, item.buildGroupId)
                      }
                      className="p-2.5 text-[#0e1b4d] hover:text-[#005bd3]"
                      aria-label="Aumentar cantidad"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => removeItem(item.productId, item.buildGroupId)}
                    className="p-2.5 rounded-full text-[#0e1b4d]/45 hover:text-[#e32402] hover:bg-[#e32402]/10"
                    aria-label="Eliminar producto"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <aside className="lg:col-span-5 lg:sticky lg:top-28 rounded-[20px] border border-[#0e1b4d]/10 bg-white p-5 sm:p-6 shadow-xs space-y-5">
          <div>
            <h2 className="font-heading text-base sm:text-lg font-bold text-[#0e1b4d]">
              Previsualizaci&oacute;n de Split-Order (Smart Router)
            </h2>
            <p className="text-xs text-[#0e1b4d]/65 mt-1">
              Calculado en tiempo real por el BFF para optimizar fletes por almac&eacute;n (Error
              Mortal #5).
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="cart-cp" className="text-xs font-bold text-[#0e1b4d]">
              C&oacute;digo Postal de destino (5 d&iacute;gitos MX)
            </label>
            <input
              id="cart-cp"
              type="text"
              maxLength={5}
              value={postalCode}
              onChange={(e) => setPostalCode(e.target.value.replace(/\D/g, '').slice(0, 5))}
              className="w-40 rounded-full border border-[#0e1b4d]/20 bg-[#eff0f5] px-4 py-2 text-sm font-mono font-bold text-[#0e1b4d] focus:border-[#005bd3] focus:bg-white focus:outline-none"
            />
          </div>

          {loadingPlan && (
            <div className="text-xs text-[#0e1b4d]/65">Calculando rutas y fletes...</div>
          )}

          {planError && (
            <div className="rounded-2xl border border-[#e32402]/30 bg-[#e32402]/10 p-3 text-xs text-[#e32402]">
              {planError}
            </div>
          )}

          {splitPlan && (
            <div className="space-y-4">
              <div className="space-y-2.5">
                {splitPlan.groups.map((grp, idx) => (
                  <div
                    key={grp.groupKey}
                    className="rounded-2xl bg-[#eff0f5] p-3.5 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2 font-bold text-[#0e1b4d]">
                      <span className="inline-flex items-center gap-1.5">
                        {grp.sourceType === 'LOCAL_WAREHOUSE' ? (
                          <Package className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                        ) : grp.sourceType === 'LOCAL_ASSEMBLY' ? (
                          <Wrench className="h-3.5 w-3.5 text-[#4770db] shrink-0" />
                        ) : (
                          <Truck className="h-3.5 w-3.5 text-[#005bd3] shrink-0" />
                        )}
                        Sub-orden #{idx + 1}: {grp.warehouseLabel}
                      </span>
                      <span className="tabular-nums shrink-0">
                        {grp.shippingCostCents === 0
                          ? 'Envío Gratis'
                          : formatMoneyCents(grp.shippingCostCents)}
                      </span>
                    </div>
                    <div className="text-[#0e1b4d]/65">
                      ETA: {grp.etaLabel} &middot; {grp.items.length} l&iacute;nea(s)
                    </div>
                  </div>
                ))}
              </div>

              <div className="border-t border-[#0e1b4d]/10 pt-4 space-y-2 text-sm">
                <div className="flex justify-between text-[#0e1b4d]/75">
                  <span>Subtotal productos (IVA incl.)</span>
                  <span className="tabular-nums">{formatMoneyCents(splitPlan.subtotalCents)}</span>
                </div>
                <div className="flex justify-between text-[#0e1b4d]/75">
                  <span>Env&iacute;os combinados ({splitPlan.groups.length} sub-&oacute;rdenes)</span>
                  <span className="tabular-nums">
                    {formatMoneyCents(splitPlan.shippingTotalCents)}
                  </span>
                </div>
                <div className="flex justify-between text-xs text-[#0e1b4d]/60">
                  <span>IVA 16% desglosado</span>
                  <span className="tabular-nums">{formatMoneyCents(splitPlan.taxTotalCents)}</span>
                </div>
                <div className="flex justify-between font-heading text-lg font-extrabold text-[#0e1b4d] pt-2 border-t border-[#0e1b4d]/10">
                  <span>Total Autorizado</span>
                  <span className="tabular-nums">{formatMoneyCents(splitPlan.grandTotalCents)}</span>
                </div>
              </div>

              <Link
                href="/checkout"
                className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[#005bd3] px-5 py-3 text-sm font-bold text-white hover:bg-[#4770db] transition-colors"
              >
                Continuar al Checkout H&iacute;brido
                <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
