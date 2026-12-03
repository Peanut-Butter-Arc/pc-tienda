import { InsufficientStockError } from '../../contracts/errors.js';
import type { CtStockByWarehouseMap } from './ct.schemas.js';
import { getCtWarehouseMeta } from './ct-warehouses.js';

export interface CtWarehousePlan {
  almacen: string;
  items: Array<{ codigoCt: string; qty: number }>;
  estimatedDistanceScore: number;
}

function computeZipDistanceScore(warehouseCode: string, customerZip: string, preferredWarehouse: string): number {
  const customerPrefix = Number.parseInt(customerZip.slice(0, 2), 10);
  const whPrefix = getCtWarehouseMeta(warehouseCode)?.zipPrefix;
  let score = 50;
  if (Number.isFinite(customerPrefix) && whPrefix !== undefined) {
    score = Math.abs(customerPrefix - whPrefix);
  }
  // Ligero bono de empate si coincide con el almacén preferido configurado
  if (warehouseCode === preferredWarehouse) {
    score = Math.max(0, score - 0.5);
  }
  return score;
}

/**
 * R-CT-04 + Regla 1 de CT-Connect:
 * `POST /pedido` solo acepta un campo string `almacen`.
 * 1) Busca primero un único almacén que tenga stock >= (qty + safetyBuffer) para TODOS los SKUs
 *    y elige el más cercano al `customerZip`.
 * 2) Si ningún almacén individual cubre todo el pedido, aplica greedy set-cover por cercanía y cobertura
 *    para dividir en el mínimo número posible de almacenes (`N` sub-órdenes / guías).
 */
export function selectOptimalCtWarehouseFromStocks(input: {
  items: Array<{ codigoCt: string; qty: number }>;
  stockBySku: Map<string, CtStockByWarehouseMap>;
  customerZip: string;
  safetyBuffer?: number | undefined;
  preferredWarehouse?: string | undefined;
}): CtWarehousePlan[] {
  const safetyBuffer = input.safetyBuffer ?? 2;
  const preferredWarehouse = input.preferredWarehouse ?? '01A';

  if (input.items.length === 0) return [];

  // Acumular cantidades por SKU por si vinieran líneas repetidas
  const requiredBySku = new Map<string, number>();
  for (const item of input.items) {
    requiredBySku.set(item.codigoCt, (requiredBySku.get(item.codigoCt) ?? 0) + item.qty);
  }

  // Recolectar universo de códigos de almacén conocidos
  const allWarehouses = new Set<string>();
  for (const skuMap of input.stockBySku.values()) {
    for (const wh of Object.keys(skuMap)) {
      allWarehouses.add(wh);
    }
  }

  const getAvailableWithBuffer = (wh: string, codigoCt: string): number => {
    const skuMap = input.stockBySku.get(codigoCt);
    const raw = skuMap?.[wh]?.existencia ?? 0;
    return Math.max(0, raw - safetyBuffer);
  };

  // Paso 1: Intentar consolidar TODO en 1 único almacén
  const singleCandidates: string[] = [];
  for (const wh of allWarehouses) {
    let coversAll = true;
    for (const [sku, qty] of requiredBySku.entries()) {
      if (getAvailableWithBuffer(wh, sku) < qty) {
        coversAll = false;
        break;
      }
    }
    if (coversAll) {
      singleCandidates.push(wh);
    }
  }

  const bestWh = singleCandidates[0];
  if (bestWh !== undefined) {
    singleCandidates.sort(
      (a, b) =>
        computeZipDistanceScore(a, input.customerZip, preferredWarehouse) -
        computeZipDistanceScore(b, input.customerZip, preferredWarehouse),
    );
    const chosenWh = singleCandidates[0] ?? bestWh;
    return [
      {
        almacen: chosenWh,
        items: Array.from(requiredBySku.entries()).map(([codigoCt, qty]) => ({ codigoCt, qty })),
        estimatedDistanceScore: computeZipDistanceScore(chosenWh, input.customerZip, preferredWarehouse),
      },
    ];
  }

  // Paso 2: Split greedy por cobertura de SKUs faltantes y cercanía
  const remaining = new Map<string, number>(requiredBySku);
  const plansByWarehouse = new Map<string, Map<string, number>>();
  const usedWarehouses = new Set<string>();

  while (remaining.size > 0) {
    let bestWh: string | null = null;
    let bestCoveredCount = 0;
    let bestTotalUnitsCovered = 0;
    let bestDistScore = Number.POSITIVE_INFINITY;

    for (const wh of allWarehouses) {
      if (usedWarehouses.has(wh)) continue;
      let fullSkuCount = 0;
      let unitsCovered = 0;

      for (const [sku, needed] of remaining.entries()) {
        const avail = getAvailableWithBuffer(wh, sku);
        if (avail > 0) {
          unitsCovered += Math.min(avail, needed);
          if (avail >= needed) {
            fullSkuCount += 1;
          }
        }
      }

      if (unitsCovered === 0) continue;

      const dist = computeZipDistanceScore(wh, input.customerZip, preferredWarehouse);
      const isBetter =
        fullSkuCount > bestCoveredCount ||
        (fullSkuCount === bestCoveredCount && unitsCovered > bestTotalUnitsCovered) ||
        (fullSkuCount === bestCoveredCount &&
          unitsCovered === bestTotalUnitsCovered &&
          dist < bestDistScore);

      if (isBetter) {
        bestWh = wh;
        bestCoveredCount = fullSkuCount;
        bestTotalUnitsCovered = unitsCovered;
        bestDistScore = dist;
      }
    }

    if (!bestWh) {
      const missing = Array.from(remaining.entries()).map(([codigoCt, qty]) => ({ codigoCt, qty }));
      throw new InsufficientStockError(
        `Stock insuficiente en CT Internacional (considerando buffer=${safetyBuffer}) para completar split de almacenes`,
        { missing },
      );
    }

    usedWarehouses.add(bestWh);
    const allocated = new Map<string, number>();

    for (const [sku, needed] of Array.from(remaining.entries())) {
      const avail = getAvailableWithBuffer(bestWh, sku);
      if (avail <= 0) continue;
      const take = Math.min(avail, needed);
      allocated.set(sku, take);
      const left = needed - take;
      if (left <= 0) {
        remaining.delete(sku);
      } else {
        remaining.set(sku, left);
      }
    }

    plansByWarehouse.set(bestWh, allocated);
  }

  return Array.from(plansByWarehouse.entries()).map(([almacen, skuMap]) => ({
    almacen,
    items: Array.from(skuMap.entries()).map(([codigoCt, qty]) => ({ codigoCt, qty })),
    estimatedDistanceScore: computeZipDistanceScore(almacen, input.customerZip, preferredWarehouse),
  }));
}
