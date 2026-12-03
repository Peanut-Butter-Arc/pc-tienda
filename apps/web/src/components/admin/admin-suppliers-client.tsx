'use client';

import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Minus,
  PlugZap,
  Plus,
  Power,
  RefreshCw,
  ShieldAlert,
  Zap,
} from 'lucide-react';
import type { CtCatalogSyncReport, CtConnectivityProbeReport } from '@pc-tienda/dropshipping';
import type { MasterProductDTO } from '@/lib/contracts';
import { formatMoneyCents } from '@/lib/format';
import type { SupplierHealthRecord, SystemRuntimeFlags } from '@/lib/sandbox/seed';

export function AdminSuppliersClient({
  initialSuppliers,
  initialFlags,
  initialProducts,
  totalCatalogCount,
}: {
  initialSuppliers: SupplierHealthRecord[];
  initialFlags: SystemRuntimeFlags;
  initialProducts: MasterProductDTO[];
  totalCatalogCount?: number;
}) {
  const [suppliers, setSuppliers] = useState(initialSuppliers);
  const [flags, setFlags] = useState(initialFlags);
  const [products, setProducts] = useState(initialProducts);
  const [catalogTotal, setCatalogTotal] = useState(totalCatalogCount ?? initialProducts.length);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ctSkuInput, setCtSkuInput] = useState('');
  const [ctWarehouseInput, setCtWarehouseInput] = useState('27A');
  const [ctProbeResult, setCtProbeResult] = useState<{
    configured: boolean;
    missingVars: string[];
    report: CtConnectivityProbeReport | null;
  } | null>(null);
  const [ctSyncResult, setCtSyncResult] = useState<{
    configured: boolean;
    missingVars: string[];
    syncReport: CtCatalogSyncReport | null;
  } | null>(null);

  async function refreshPreviewCatalog() {
    const catRes = await fetch('/api/catalog?page=1&pageSize=30&inStockOnly=false', {
      cache: 'no-store',
    });
    if (catRes.ok) {
      const catData = (await catRes.json()) as {
        products: MasterProductDTO[];
        totalCount?: number;
      };
      setProducts(catData.products);
      if (typeof catData.totalCount === 'number') {
        setCatalogTotal(catData.totalCount);
      }
    }
  }

  async function handleSyncCtCatalog() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/suppliers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'SYNC_CT_CATALOG' }),
      });
      const data = (await res.json()) as {
        ctSync?: {
          configured: boolean;
          missingVars: string[];
          syncReport: CtCatalogSyncReport | null;
        };
        error?: { message: string };
      };
      if (!res.ok || !data.ctSync) {
        setFeedback(data.error?.message ?? 'Error al sincronizar el catálogo completo de CT.');
        return;
      }
      setCtSyncResult(data.ctSync);
      if (!data.ctSync.configured || !data.ctSync.syncReport) {
        setFeedback(
          `Faltan credenciales FTP de CT: ${data.ctSync.missingVars.join(', ')}`,
        );
        return;
      }
      await refreshPreviewCatalog();
      const rep = data.ctSync.syncReport;
      setFeedback(
        `Catálogo CT sincronizado: ${rep.totalFtpItems} productos FTP, ${rep.sellableCount} vendibles (${rep.oaxacaSellableCount} en Oaxaca 27A, ${rep.pcBuilderCount} PC Builder, TC USD/MXN ${rep.exchangeRateUsdMxn}).`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleProbeCt() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/suppliers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'PROBE_CT',
          ...(ctSkuInput.trim() ? { sampleSku: ctSkuInput.trim() } : {}),
          ...(ctWarehouseInput.trim() ? { warehouseCode: ctWarehouseInput.trim() } : {}),
        }),
      });
      const data = (await res.json()) as {
        ctProbe?: {
          configured: boolean;
          missingVars: string[];
          report: CtConnectivityProbeReport | null;
        };
        error?: { message: string };
      };
      if (!res.ok || !data.ctProbe) {
        setFeedback(data.error?.message ?? 'Error al probar conexión con CT Internacional.');
        return;
      }
      setCtProbeResult(data.ctProbe);
      if (!data.ctProbe.configured) {
        setFeedback(
          `Faltan credenciales de CT en variables de entorno: ${data.ctProbe.missingVars.join(', ')}`,
        );
      } else if (data.ctProbe.report?.ok) {
        setFeedback(
          `CT Internacional respondió OK en ${data.ctProbe.report.totalDurationMs}ms (TC USD/MXN: ${data.ctProbe.report.exchangeRateCheck.tipoCambio ?? '-'}).`,
        );
      } else {
        setFeedback(
          `CT respondió con error: ${data.ctProbe.report?.tokenCheck.error ?? data.ctProbe.report?.exchangeRateCheck.error ?? 'revisa detalle'}`,
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function updateFlags(patch: Record<string, unknown>, message: string) {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/suppliers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          suppliers: SupplierHealthRecord[];
          runtimeFlags: SystemRuntimeFlags;
        };
        setSuppliers(data.suppliers);
        setFlags(data.runtimeFlags);
        setFeedback(message);
        await refreshPreviewCatalog();
      }
    } finally {
      setBusy(false);
    }
  }

  async function adjustStock(productId: string, delta: number) {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId, delta }),
      });
      const data = (await res.json()) as {
        product?: MasterProductDTO;
        error?: { message: string };
      };
      const updatedProduct = data.product;
      if (!res.ok || !updatedProduct) {
        setFeedback(data.error?.message ?? 'No se pudo ajustar inventario.');
        return;
      }
      setProducts((prev) => prev.map((p) => (p.id === productId ? updatedProduct : p)));
      setFeedback(
        `Stock local de ${updatedProduct.name} -> ${updatedProduct.localStockOnHand} pzas. Todos los navegadores en "/" o "/productos/..." recibieron el cambio por SSE en <500ms.`
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">
          Salud de Mayoristas, Kill-Switches (R-OPS-03) e Inventario Local Realtime
        </h1>
        <p className="text-xs text-slate-500">
          Control operativo instantáneo sobre CT Internacional (API-CONNECT 1.0.11), CVA Respaldo y
          stock físico en tienda.
        </p>
      </div>

      {feedback && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs font-medium text-blue-900">
          {feedback}
        </div>
      )}

      {/* Kill-Switch global y simuladores de caos */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Power className="h-4 w-4 text-rose-600" />
              Kill-Switches Globales (R-OPS-03)
            </h2>
            <span className="font-mono text-xs text-slate-500">
              USD/MXN: ${flags.usdToMxnRate} (+{flags.currencySpreadBps} bps)
            </span>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-sm">
            <div>
              <div className="font-semibold text-slate-900">Canal Dropshipping Global</div>
              <div className="text-xs text-slate-500">
                Apagar mantiene activo únicamente inventario local y reparaciones.
              </div>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void updateFlags(
                  { dropshippingEnabled: !flags.dropshippingEnabled },
                  `Dropshipping global ${!flags.dropshippingEnabled ? 'REACTIVADO' : 'APAGADO (Kill-Switch)'}.`
                )
              }
              className={`rounded-lg px-3 py-1.5 text-xs font-bold text-white ${
                flags.dropshippingEnabled
                  ? 'bg-emerald-600 hover:bg-rose-600'
                  : 'bg-rose-600 hover:bg-emerald-600'
              }`}
            >
              {flags.dropshippingEnabled ? 'ACTIVO (Clic para apagar)' : 'PAUSADO (Clic para activar)'}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void updateFlags(
                  { simulateSupplierOutage: !flags.simulateSupplierOutage },
                  `Simulación de caída CT (HTTP 503): ${!flags.simulateSupplierOutage ? 'ACTIVA' : 'DESACTIVADA'}.`
                )
              }
              className={`rounded-xl border p-3 text-left font-semibold ${
                flags.simulateSupplierOutage
                  ? 'border-rose-300 bg-rose-50 text-rose-900'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                Simular Outage 503 CT
              </div>
              <div className="font-normal text-[11px] mt-1">
                {flags.simulateSupplierOutage ? 'ACTIVO: Checkout abortará live-check' : 'Inactivo'}
              </div>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void updateFlags(
                  { simulatePriceSpikePct: flags.simulatePriceSpikePct === 0 ? 25 : 0 },
                  `Simulación de subida súbita de costo mayorista: ${
                    flags.simulatePriceSpikePct === 0 ? '+25% (bloquea R-DROP-04)' : '0%'
                  }.`
                )
              }
              className={`rounded-xl border p-3 text-left font-semibold ${
                flags.simulatePriceSpikePct > 0
                  ? 'border-amber-300 bg-amber-50 text-amber-900'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center gap-1.5">
                <ShieldAlert className="h-4 w-4 text-rose-600" />
                Simular +25% Costo Live-Check
              </div>
              <div className="font-normal text-[11px] mt-1">
                {flags.simulatePriceSpikePct > 0
                  ? `ACTIVO (+${flags.simulatePriceSpikePct}%): Protege margen R-DROP-04`
                  : 'Inactivo (0%)'}
              </div>
            </button>
          </div>
        </div>

        {/* Estado de mayoristas */}
        <div className="lg:col-span-6 space-y-3">
          {suppliers.map((sup) => (
            <div
              key={sup.supplierCode}
              className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                    <Activity className="h-4 w-4 text-emerald-600" />
                    {sup.supplierName}
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    Health: {sup.healthScore}% · Rechazos: {sup.rejectionRatePct}% · Latencia:{' '}
                    {sup.avgLatencyMs} ms
                  </div>
                </div>
                <div className="flex gap-1.5 text-[11px]">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void updateFlags(
                        {
                          toggleSupplierCode: sup.supplierCode,
                          supplierKillSwitch: !sup.killSwitchActive,
                        },
                        `Kill-Switch ${sup.supplierCode} -> ${!sup.killSwitchActive ? 'PAUSADO' : 'ACTIVO'}`
                      )
                    }
                    className={`rounded px-2.5 py-1 font-semibold text-white ${
                      sup.killSwitchActive ? 'bg-rose-600' : 'bg-slate-900'
                    }`}
                  >
                    {sup.killSwitchActive ? 'Kill-Switch ON' : 'Kill-Switch OFF'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void updateFlags(
                        {
                          toggleSupplierCode: sup.supplierCode,
                          supplierCircuitOpen: !sup.circuitOpen,
                        },
                        `Circuit Breaker ${sup.supplierCode} -> ${!sup.circuitOpen ? 'ABIERTO' : 'CERRADO'}`
                      )
                    }
                    className={`rounded border px-2.5 py-1 font-semibold ${
                      sup.circuitOpen
                        ? 'border-amber-400 bg-amber-100 text-amber-900'
                        : 'border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    {sup.circuitOpen ? 'Circuito OPEN' : 'Circuito CLOSED'}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {sup.warehouses.map((wh) => (
                  <span
                    key={wh.code}
                    className="rounded bg-slate-100 px-2 py-0.5 font-mono text-slate-700"
                  >
                    {wh.label}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Diagnóstico Live CT-Connect v1.0.11 */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <PlugZap className="h-4 w-4 text-blue-600" />
              Diagnóstico Live CT Internacional (`CT-Connect v1.0.11`, solo lectura)
            </h2>
            <p className="text-xs text-slate-500">
              Prueba <code>POST /cliente/token</code>, <code>GET /pedido/tipoCambio</code>,{' '}
              <code>GET /existencia/promociones</code> y detalle de un SKU real sin crear pedidos.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <input
              type="text"
              value={ctSkuInput}
              onChange={(e) => setCtSkuInput(e.target.value)}
              placeholder="SKU CT opcional (ej. CPURYZ...)"
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
            />
            <input
              type="text"
              value={ctWarehouseInput}
              onChange={(e) => setCtWarehouseInput(e.target.value)}
              placeholder="Almacén (27A)"
              className="w-24 rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleProbeCt()}
              className="rounded-lg bg-slate-900 px-3.5 py-1.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {busy ? 'Probando CT...' : 'Probar Conexión CT'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSyncCtCatalog()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#005bd3] px-3.5 py-1.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
              {busy ? 'Sincronizando CT...' : 'Sincronizar Todo CT (FTP)'}
            </button>
          </div>
        </div>

        {ctSyncResult && (
          <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 text-xs space-y-2">
            {!ctSyncResult.configured || !ctSyncResult.syncReport ? (
              <div className="text-amber-800 font-medium">
                Faltan credenciales FTP de CT: <code>{ctSyncResult.missingVars.join(', ')}</code>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-slate-900">
                  <span className="inline-flex items-center gap-1.5">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    Sincronizaci&oacute;n completa CT FTP + TC Live
                  </span>
                  <span className="font-mono text-slate-600">
                    {ctSyncResult.syncReport.durationMs} ms &middot; TC USD/MXN $
                    {ctSyncResult.syncReport.exchangeRateUsdMxn} ({ctSyncResult.syncReport.exchangeRateSource})
                  </span>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  <div className="rounded-lg bg-white border border-blue-100 p-2.5">
                    <div className="text-slate-500">Total FTP CT</div>
                    <div className="font-bold text-slate-900 tabular-nums">
                      {ctSyncResult.syncReport.totalFtpItems} SKUs
                    </div>
                  </div>
                  <div className="rounded-lg bg-white border border-blue-100 p-2.5">
                    <div className="text-slate-500">Vendibles Nacional</div>
                    <div className="font-bold text-slate-900 tabular-nums">
                      {ctSyncResult.syncReport.sellableCount}
                    </div>
                  </div>
                  <div className="rounded-lg bg-white border border-blue-100 p-2.5">
                    <div className="text-slate-500">Oaxaca (27A)</div>
                    <div className="font-bold text-emerald-700 tabular-nums">
                      {ctSyncResult.syncReport.oaxacaSellableCount}
                    </div>
                  </div>
                  <div className="rounded-lg bg-white border border-blue-100 p-2.5">
                    <div className="text-slate-500">PC Builder Compat.</div>
                    <div className="font-bold text-blue-700 tabular-nums">
                      {ctSyncResult.syncReport.pcBuilderCount}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {ctProbeResult && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs space-y-2">
            {!ctProbeResult.configured ? (
              <div className="text-amber-800 font-medium">
                Faltan variables de entorno: <code>{ctProbeResult.missingVars.join(', ')}</code>
              </div>
            ) : (
              ctProbeResult.report && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                    <span className="inline-flex items-center gap-1.5 text-slate-900">
                      <CheckCircle2
                        className={`h-4 w-4 ${
                          ctProbeResult.report.ok ? 'text-emerald-600' : 'text-rose-600'
                        }`}
                      />
                      Base URL: <code>{ctProbeResult.report.baseUrl}</code>
                    </span>
                    <span className="font-mono text-slate-600">
                      Latencia total: {ctProbeResult.report.totalDurationMs} ms
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                    <div className="rounded-lg bg-white border border-slate-200 p-2.5">
                      <div className="font-semibold">1. Auth JWT (/cliente/token)</div>
                      <div className="text-slate-600">
                        {ctProbeResult.report.tokenCheck.ok
                          ? `OK (${ctProbeResult.report.tokenCheck.durationMs}ms)`
                          : ctProbeResult.report.tokenCheck.error}
                      </div>
                    </div>
                    <div className="rounded-lg bg-white border border-slate-200 p-2.5">
                      <div className="font-semibold">2. Tipo de Cambio</div>
                      <div className="text-slate-600">
                        {ctProbeResult.report.exchangeRateCheck.ok
                          ? `USD/MXN: $${ctProbeResult.report.exchangeRateCheck.tipoCambio}`
                          : (ctProbeResult.report.exchangeRateCheck.error ?? 'Error')}
                      </div>
                    </div>
                    <div className="rounded-lg bg-white border border-slate-200 p-2.5">
                      <div className="font-semibold">3. Catálogo Promociones</div>
                      <div className="text-slate-600">
                        {ctProbeResult.report.promotionsCheck.ok
                          ? `${ctProbeResult.report.promotionsCheck.count} artículos (${ctProbeResult.report.promotionsCheck.durationMs}ms)`
                          : (ctProbeResult.report.promotionsCheck.error ?? 'Error')}
                      </div>
                    </div>
                  </div>
                  {ctProbeResult.report.sampleDetailCheck && (
                    <pre className="max-h-40 overflow-auto rounded-lg bg-slate-900 p-2.5 text-[11px] font-mono text-emerald-300">
                      {JSON.stringify(ctProbeResult.report.sampleDetailCheck, null, 2)}
                    </pre>
                  )}
                </div>
              )
            )}
          </div>
        )}
      </section>

      {/* Ajuste de stock local Realtime (Hito de integración 4!) */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Zap className="h-4 w-4 text-blue-600" />
              Vista Previa de Cat&aacute;logo ({products.length} de {catalogTotal} SKUs) &middot; Modelo 100% Dropship CT
            </h2>
            <p className="text-xs text-slate-500">
              Stock f&iacute;sico propio en <code>0</code> por defecto (solo trabajamos con existencias reales de CT Internacional); puedes ajustar temporalmente aqu&iacute; para pruebas SSE en vivo (&lt; 500ms).
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-4">Componente</th>
                <th className="py-2 pr-4">MPN</th>
                <th className="py-2 pr-4">Precio MXN</th>
                <th className="py-2 pr-4">Local Físico</th>
                <th className="py-2 pr-4">Reservado</th>
                <th className="py-2 pr-4">Dropship Seguro</th>
                <th className="py-2 text-right">Ajustar Local</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {products.map((prod) => (
                <tr key={prod.id}>
                  <td className="py-2.5 pr-4 font-semibold text-slate-900">{prod.name}</td>
                  <td className="py-2.5 pr-4 font-mono text-slate-500">{prod.mpn}</td>
                  <td className="py-2.5 pr-4 tabular-nums font-medium">
                    {formatMoneyCents(prod.retailPriceCents)}
                  </td>
                  <td className="py-2.5 pr-4 tabular-nums font-bold text-slate-900">
                    {prod.localStockOnHand}
                  </td>
                  <td className="py-2.5 pr-4 tabular-nums text-amber-700">
                    {prod.localStockReserved}
                  </td>
                  <td className="py-2.5 pr-4 tabular-nums text-blue-700">
                    {prod.dropshipAvailableQty}
                  </td>
                  <td className="py-2.5 text-right">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        disabled={busy || prod.localStockOnHand <= prod.localStockReserved}
                        onClick={() => void adjustStock(prod.id, -1)}
                        className="rounded border border-slate-200 p-1 hover:bg-slate-100 disabled:opacity-40"
                        aria-label={`Restar 1 stock local de ${prod.name}`}
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void adjustStock(prod.id, 1)}
                        className="rounded border border-slate-200 p-1 hover:bg-slate-100 disabled:opacity-40"
                        aria-label={`Sumar 1 stock local de ${prod.name}`}
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
