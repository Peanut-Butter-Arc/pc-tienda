import crypto from 'node:crypto';
import type { CurrencyISO } from '@repo/contracts';
import {
  assertSafeIntegerCents,
  normalizeTargetDateISO,
  type FulfillmentCostExpectation,
  type GatewaySettlementRecord,
  type LedgerTransactionBalanceRow,
  type OrderPaidSnapshot,
  type ReconciliationDiscrepancy,
  type ReconciliationReport,
  type SupplierInvoiceRecord,
} from '../contracts/index.js';
import type {
  ReconciliationDataRepository,
  StructuredLogger,
} from '../ports/observability-ports.js';
import type { OTelMetricsRegistry, OTelTracer } from '../telemetry/otel.js';
import type { AlertDispatcherService } from '../alerts/alert-dispatcher.js';

export interface ReconcileDailyOptions {
  currency?: CurrencyISO | undefined;
  correlationId?: string | undefined;
}

export interface DailyReconciliationDeps {
  repository: ReconciliationDataRepository;
  alertDispatcher?: AlertDispatcherService | undefined;
  tracer?: OTelTracer | undefined;
  metrics?: OTelMetricsRegistry | undefined;
  loggerFactory?: ((correlationId: string) => StructuredLogger) | undefined;
  now?: (() => Date) | undefined;
}

function sumSafeInts(values: number[]): number {
  let total = 0n;
  for (const v of values) {
    if (!Number.isSafeInteger(v)) {
      throw new Error(`R-ARCH-01: Valor monetario no entero detectado en conciliación (${v})`);
    }
    total += BigInt(v);
  }
  const asNum = Number(total);
  if (!Number.isSafeInteger(asNum)) {
    throw new Error(`Overflow entero seguro en suma de conciliación: ${total.toString()}`);
  }
  return asNum;
}

/**
 * Función pura de Triple Match Contable y Financiero (R-PAY-07):
 * Cruza exactamente en centavos (zero floats):
 *   (1) Órdenes pagadas en DB vs Liquidaciones/Settlements de Pasarela (Stripe / MercadoPago)
 *   (2) Sub-órdenes aceptadas por mayoristas (snapshot inmutable R-DROP-07) vs Facturas de Proveedores
 *   (3) Asientos de Doble Partida (`ledger_entries`, R-PAY-04) vs Órdenes pagadas
 */
export function computeTripleMatchReconciliation(input: {
  reportId: string;
  targetDateISO: string;
  currency: CurrencyISO;
  paidOrders: OrderPaidSnapshot[];
  settlements: GatewaySettlementRecord[];
  supplierFulfillments: FulfillmentCostExpectation[];
  supplierInvoices: SupplierInvoiceRecord[];
  ledgerTransactions: LedgerTransactionBalanceRow[];
  correlationId: string;
  executedAtIso: string;
}): ReconciliationReport {
  const discrepancies: ReconciliationDiscrepancy[] = [];
  const { currency } = input;

  // ---------------------------------------------------------------------------
  // PATA 1: Órdenes Pagadas vs Liquidaciones/Settlements de Stripe / MercadoPago
  // ---------------------------------------------------------------------------
  const orderMap = new Map<string, OrderPaidSnapshot>();
  for (const order of input.paidOrders) {
    orderMap.set(order.orderId, order);
  }

  const settlementsByOrder = new Map<string, GatewaySettlementRecord[]>();
  for (const s of input.settlements) {
    // Validar invariante interna de la liquidación: gross - fee - refunded === net
    const expectedNet = s.grossCents - s.feeCents - s.refundedCents;
    if (s.netCents !== expectedNet) {
      const delta = Math.abs(s.netCents - expectedNet);
      discrepancies.push({
        type: 'ORDER_VS_SETTLEMENT_AMOUNT_MISMATCH',
        severity: 'CRITICAL',
        referenceId: s.settlementRef,
        orderId: s.orderId ?? undefined,
        expectedCents: expectedNet,
        actualCents: s.netCents,
        deltaCents: delta,
        currency,
        description: `Liquidación ${s.gateway} (${s.settlementRef}) con aritmética neta inconsistente: gross(${s.grossCents}) - fee(${s.feeCents}) - refunded(${s.refundedCents}) != net(${s.netCents}).`,
      });
    }

    if (!s.orderId) {
      discrepancies.push({
        type: 'ORPHAN_GATEWAY_SETTLEMENT',
        severity: 'CRITICAL',
        referenceId: s.settlementRef,
        expectedCents: 0,
        actualCents: s.grossCents,
        deltaCents: s.grossCents,
        currency,
        description: `Liquidación huérfana de ${s.gateway} (${s.settlementRef}) por ${s.grossCents} centavos sin order_id asociado.`,
      });
      continue;
    }

    if (!orderMap.has(s.orderId)) {
      discrepancies.push({
        type: 'ORPHAN_GATEWAY_SETTLEMENT',
        severity: 'CRITICAL',
        referenceId: s.settlementRef,
        orderId: s.orderId,
        expectedCents: 0,
        actualCents: s.grossCents,
        deltaCents: s.grossCents,
        currency,
        description: `Liquidación ${s.gateway} (${s.settlementRef}) por ${s.grossCents} centavos apunta a orden ${s.orderId} inexistente o no pagada.`,
      });
      continue;
    }

    const list = settlementsByOrder.get(s.orderId) ?? [];
    list.push(s);
    settlementsByOrder.set(s.orderId, list);
  }

  for (const order of input.paidOrders) {
    const matched = settlementsByOrder.get(order.orderId) ?? [];
    if (matched.length === 0) {
      discrepancies.push({
        type: 'MISSING_GATEWAY_SETTLEMENT',
        severity: 'CRITICAL',
        referenceId: order.orderNumber,
        orderId: order.orderId,
        expectedCents: order.totalCents,
        actualCents: 0,
        deltaCents: order.totalCents,
        currency,
        description: `Orden pagada ${order.orderNumber} (${order.totalCents} centavos) carece de liquidación en pasarela.`,
      });
      continue;
    }

    const settledGross = sumSafeInts(matched.map((m) => m.grossCents));
    if (settledGross !== order.totalCents) {
      const delta = Math.abs(order.totalCents - settledGross);
      discrepancies.push({
        type: 'ORDER_VS_SETTLEMENT_AMOUNT_MISMATCH',
        severity: 'CRITICAL',
        referenceId: order.orderNumber,
        orderId: order.orderId,
        expectedCents: order.totalCents,
        actualCents: settledGross,
        deltaCents: delta,
        currency,
        description: `Orden ${order.orderNumber}: total cobrado DB (${order.totalCents}) != bruto liquidado pasarela (${settledGross}).`,
      });
    }

    const settledRefunded = sumSafeInts(matched.map((m) => m.refundedCents));
    if (settledRefunded !== order.refundedCents) {
      const delta = Math.abs(order.refundedCents - settledRefunded);
      discrepancies.push({
        type: 'ORDER_VS_SETTLEMENT_AMOUNT_MISMATCH',
        severity: 'CRITICAL',
        referenceId: order.orderNumber,
        orderId: order.orderId,
        expectedCents: order.refundedCents,
        actualCents: settledRefunded,
        deltaCents: delta,
        currency,
        description: `Orden ${order.orderNumber}: reembolsado en DB (${order.refundedCents}) != reembolsado en pasarela (${settledRefunded}).`,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // PATA 2: Sub-órdenes Aceptadas vs Facturas/Cargos de Mayoristas
  // ---------------------------------------------------------------------------
  const fulfillmentMap = new Map<string, FulfillmentCostExpectation>();
  const fulfillmentBySupplierOrderId = new Map<string, FulfillmentCostExpectation>();
  for (const fo of input.supplierFulfillments) {
    fulfillmentMap.set(fo.fulfillmentOrderId, fo);
    if (fo.supplierOrderId) {
      fulfillmentBySupplierOrderId.set(`${fo.supplierId}:${fo.supplierOrderId}`, fo);
    }
  }

  const invoicesByFo = new Map<string, SupplierInvoiceRecord[]>();
  for (const inv of input.supplierInvoices) {
    let targetFoId = inv.fulfillmentOrderId;
    if (!targetFoId && inv.supplierOrderId) {
      targetFoId =
        fulfillmentBySupplierOrderId.get(`${inv.supplierId}:${inv.supplierOrderId}`)
          ?.fulfillmentOrderId ?? null;
    }

    if (!targetFoId || !fulfillmentMap.has(targetFoId)) {
      discrepancies.push({
        type: 'ORPHAN_SUPPLIER_INVOICE',
        severity: 'CRITICAL',
        referenceId: inv.invoiceFolio,
        fulfillmentOrderId: inv.fulfillmentOrderId ?? undefined,
        supplierId: inv.supplierId,
        expectedCents: 0,
        actualCents: inv.billedCents,
        deltaCents: inv.billedCents,
        currency,
        description: `Factura de proveedor ${inv.invoiceFolio} por ${inv.billedCents} centavos sin sub-orden aceptada asociada.`,
      });
      continue;
    }

    const list = invoicesByFo.get(targetFoId) ?? [];
    list.push(inv);
    invoicesByFo.set(targetFoId, list);
  }

  for (const fo of input.supplierFulfillments) {
    const matched = invoicesByFo.get(fo.fulfillmentOrderId) ?? [];
    if (matched.length === 0) {
      discrepancies.push({
        type: 'MISSING_SUPPLIER_INVOICE',
        severity: 'CRITICAL',
        referenceId: fo.supplierOrderId ?? fo.fulfillmentOrderId,
        orderId: fo.orderId,
        fulfillmentOrderId: fo.fulfillmentOrderId,
        supplierId: fo.supplierId,
        expectedCents: fo.expectedTotalCents,
        actualCents: 0,
        deltaCents: fo.expectedTotalCents,
        currency,
        description: `Sub-orden dropshipping ${fo.fulfillmentOrderId} (esperado ${fo.expectedTotalCents} centavos) sin factura/cargo del proveedor.`,
      });
      continue;
    }

    const totalBilled = sumSafeInts(matched.map((m) => m.billedCents));
    if (totalBilled !== fo.expectedTotalCents) {
      const delta = Math.abs(totalBilled - fo.expectedTotalCents);
      discrepancies.push({
        type: 'SUPPLIER_COST_OVERRUN',
        severity: 'CRITICAL',
        referenceId: matched.map((m) => m.invoiceFolio).join(','),
        orderId: fo.orderId,
        fulfillmentOrderId: fo.fulfillmentOrderId,
        supplierId: fo.supplierId,
        expectedCents: fo.expectedTotalCents,
        actualCents: totalBilled,
        deltaCents: delta,
        currency,
        description: `Sub-orden ${fo.fulfillmentOrderId}: costo snapshot acordado (${fo.expectedTotalCents}) != facturado por mayorista (${totalBilled}).`,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // PATA 3: Libro Contable de Doble Partida (`ledger_entries`, R-PAY-04)
  // ---------------------------------------------------------------------------
  let ledgerImbalanceCents = 0;
  let ledgerCashDebitCentsNum = 0;
  let ledgerRevenueCreditCentsNum = 0;

  for (const tx of input.ledgerTransactions) {
    const diff = tx.debitCents - tx.creditCents;
    if (diff !== 0) {
      const absDiff = Math.abs(diff);
      ledgerImbalanceCents += diff;
      discrepancies.push({
        type: 'LEDGER_IMBALANCE',
        severity: 'CRITICAL',
        referenceId: tx.transactionId,
        expectedCents: tx.debitCents,
        actualCents: tx.creditCents,
        deltaCents: absDiff,
        currency,
        description: `Transacción contable desbalanceada ${tx.transactionId} (${tx.referenceType}/${tx.referenceId}): DEBIT=${tx.debitCents} != CREDIT=${tx.creditCents}.`,
      });
    }
    ledgerCashDebitCentsNum += tx.cashClearingDebitCents;
    ledgerRevenueCreditCentsNum += tx.revenueCreditCents;
  }

  const ordersPaidCentsNum = sumSafeInts(input.paidOrders.map((o) => o.totalCents));
  if (ordersPaidCentsNum !== ledgerCashDebitCentsNum) {
    const delta = Math.abs(ordersPaidCentsNum - ledgerCashDebitCentsNum);
    discrepancies.push({
      type: 'ORDER_VS_LEDGER_MISMATCH',
      severity: 'CRITICAL',
      referenceId: `ledger-daily:${input.targetDateISO}`,
      expectedCents: ordersPaidCentsNum,
      actualCents: ledgerCashDebitCentsNum,
      deltaCents: delta,
      currency,
      description: `Cruce DB vs Ledger: órdenes pagadas (${ordersPaidCentsNum}) != débitos CASH_CLEARING (${ledgerCashDebitCentsNum}).`,
    });
  }

  const gatewaySettledGrossCents = assertSafeIntegerCents(
    sumSafeInts(input.settlements.map((s) => s.grossCents)),
    'gatewaySettledGrossCents',
  );
  const gatewayFeesCents = assertSafeIntegerCents(
    sumSafeInts(input.settlements.map((s) => s.feeCents)),
    'gatewayFeesCents',
  );
  const gatewaySettledNetCents = assertSafeIntegerCents(
    sumSafeInts(input.settlements.map((s) => s.netCents)),
    'gatewaySettledNetCents',
  );
  const supplierExpectedCostCents = assertSafeIntegerCents(
    sumSafeInts(input.supplierFulfillments.map((f) => f.expectedTotalCents)),
    'supplierExpectedCostCents',
  );
  const supplierInvoicedCents = assertSafeIntegerCents(
    sumSafeInts(input.supplierInvoices.map((i) => i.billedCents)),
    'supplierInvoicedCents',
  );
  const totalDiscrepancyCents = assertSafeIntegerCents(
    sumSafeInts(discrepancies.map((d) => d.deltaCents)),
    'discrepancyCents',
  );

  return {
    id: input.reportId,
    targetDateISO: input.targetDateISO,
    currency,
    status: totalDiscrepancyCents === 0 ? 'MATCHED' : 'DISCREPANCY_FOUND',
    ordersPaidCount: input.paidOrders.length,
    ordersPaidCents: assertSafeIntegerCents(ordersPaidCentsNum, 'ordersPaidCents'),
    gatewaySettledGrossCents,
    gatewayFeesCents,
    gatewaySettledNetCents,
    supplierExpectedCostCents,
    supplierInvoicedCents,
    ledgerCashDebitCents: assertSafeIntegerCents(ledgerCashDebitCentsNum, 'ledgerCashDebitCents'),
    ledgerRevenueCreditCents: assertSafeIntegerCents(
      ledgerRevenueCreditCentsNum,
      'ledgerRevenueCreditCents',
    ),
    ledgerImbalanceCents,
    discrepancyCents: totalDiscrepancyCents,
    discrepancies,
    alertTriggered: totalDiscrepancyCents !== 0,
    correlationId: input.correlationId,
    executedAtIso: input.executedAtIso,
  };
}

/**
 * Servicio de Conciliación Financiera Diaria Obligatoria (R-PAY-07 / Módulo 8).
 */
export class DailyFinancialReconciliationService {
  private readonly now: () => Date;

  constructor(private readonly deps: DailyReconciliationDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  public async reconcileDailyFinancials(
    targetDateISO: string,
    options: ReconcileDailyOptions = {},
  ): Promise<ReconciliationReport> {
    const normalizedDate = normalizeTargetDateISO(targetDateISO);
    const currency: CurrencyISO = options.currency ?? 'MXN';
    const correlationId = options.correlationId ?? `reconcile-${normalizedDate}-${crypto.randomUUID().slice(0, 8)}`;
    const logger = this.deps.loggerFactory?.(correlationId);

    const run = async (): Promise<ReconciliationReport> => {
      const [paidOrders, settlements, supplierFulfillments, supplierInvoices, ledgerTransactions] =
        await Promise.all([
          this.deps.repository.listPaidOrdersForDate(normalizedDate, currency),
          this.deps.repository.listGatewaySettlementsForDate(normalizedDate, currency),
          this.deps.repository.listAcceptedSupplierFulfillmentsForDate(normalizedDate, currency),
          this.deps.repository.listSupplierInvoicesForDate(normalizedDate, currency),
          this.deps.repository.listLedgerTransactionsForDate(normalizedDate, currency),
        ]);

      const report = computeTripleMatchReconciliation({
        reportId: crypto.randomUUID(),
        targetDateISO: normalizedDate,
        currency,
        paidOrders,
        settlements,
        supplierFulfillments,
        supplierInvoices,
        ledgerTransactions,
        correlationId,
        executedAtIso: this.now().toISOString(),
      });

      await this.deps.repository.saveReconciliationReport(report);

      this.deps.metrics?.incrementCounter('reconciliation_runs_total', 1, {
        status: report.status,
        currency,
      });
      this.deps.metrics?.setGauge('reconciliation_discrepancy_cents', report.discrepancyCents, {
        currency,
        targetDateISO: normalizedDate,
      });

      if (report.discrepancyCents !== 0) {
        if (this.deps.alertDispatcher) {
          await this.deps.alertDispatcher.dispatch({
            severity: 'CRITICAL',
            category: 'RECONCILIATION_DISCREPANCY',
            title: `[P1] Discrepancia en Conciliación Financiera Diaria (${normalizedDate})`,
            message: `Triple Match detectó ${report.discrepancyCents} centavos (${currency}) de diferencia en ${report.discrepancies.length} hallazgo(s).`,
            correlationId,
            occurredAtIso: report.executedAtIso,
            metadata: {
              priority: 'P1',
              reportId: report.id,
              targetDateISO: normalizedDate,
              currency,
              discrepancyCents: report.discrepancyCents,
              ordersPaidCents: report.ordersPaidCents,
              gatewaySettledGrossCents: report.gatewaySettledGrossCents,
              supplierExpectedCostCents: report.supplierExpectedCostCents,
              supplierInvoicedCents: report.supplierInvoicedCents,
              discrepancies: report.discrepancies.slice(0, 20),
            },
          });
        } else {
          logger?.error(
            `[P1][CRITICAL] Discrepancia de conciliación ${report.discrepancyCents} centavos en ${normalizedDate}`,
            { reportId: report.id, discrepancyCount: report.discrepancies.length },
          );
        }
      } else {
        logger?.info(`Conciliación diaria ${normalizedDate} (${currency}) cuadrada a 0 centavos`, {
          reportId: report.id,
          ordersPaidCount: report.ordersPaidCount,
          ordersPaidCents: report.ordersPaidCents,
          supplierInvoicedCents: report.supplierInvoicedCents,
        });
      }

      return report;
    };

    if (this.deps.tracer) {
      return this.deps.tracer.withSpan(
        'observability.reconcileDailyFinancials',
        async (span) => {
          span.setAttribute('reconciliation.target_date', normalizedDate);
          span.setAttribute('reconciliation.currency', currency);
          const result = await run();
          span.setAttribute('reconciliation.status', result.status);
          span.setAttribute('reconciliation.discrepancy_cents', result.discrepancyCents);
          return result;
        },
        {
          correlationId,
          kind: 'INTERNAL',
        },
      );
    }

    return run();
  }
}
