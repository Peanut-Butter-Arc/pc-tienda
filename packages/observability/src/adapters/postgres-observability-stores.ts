import type { CurrencyISO, MoneyCents } from '@repo/contracts';
import { insertAuditLog, type DbQueryExecutor } from '@repo/db';
import { toDeterministicAuditUuid } from '@repo/security';
import {
  assertSafeIntegerCents,
  type FulfillmentCostExpectation,
  type GatewaySettlementRecord,
  type LedgerTransactionBalanceRow,
  type ObservabilityAlertRecord,
  type OrderPaidSnapshot,
  type ReconciliationDiscrepancy,
  type ReconciliationReport,
  type SupplierCircuitState,
  type SupplierDispatchTelemetrySample,
  type SupplierHealthAction,
  type SupplierInvoiceRecord,
} from '../contracts/index.js';
import type {
  ObservabilityAlertStore,
  ObservabilityAuditPort,
  ReconciliationDataRepository,
  SupplierHealthObservabilityRepository,
} from '../ports/observability-ports.js';

function toInt(value: string | number | bigint | null | undefined): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number') return Math.trunc(value);
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function toIso(value: string | Date | null | undefined): string {
  if (!value) return new Date().toISOString();
  return value instanceof Date ? value.toISOString() : String(value);
}

function parseJsonArray<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw === 'string') {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  }
  return [];
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

export class PostgresReconciliationRepository implements ReconciliationDataRepository {
  constructor(private readonly db: DbQueryExecutor) {}

  public async listPaidOrdersForDate(
    targetDateISO: string,
    currency: CurrencyISO,
  ): Promise<OrderPaidSnapshot[]> {
    const { rows } = await this.db.query<{
      id: string;
      order_number: string;
      total_cents: string | number;
      refunded_cents: string | number;
      currency: string;
      status: string;
      paid_at: string | Date;
    }>(
      `SELECT
         o.id,
         o.order_number,
         o.total_cents,
         COALESCE((
           SELECT SUM(p.refunded_cents)
           FROM public.payments p
           WHERE p.order_id = o.id
         ), 0) AS refunded_cents,
         o.currency,
         o.status,
         COALESCE((
           SELECT MAX(p.updated_at)
           FROM public.payments p
           WHERE p.order_id = o.id
             AND p.status IN ('captured', 'partially_refunded', 'refunded', 'disputed')
         ), o.created_at) AS paid_at
       FROM public.orders o
       WHERE o.currency = $2
         AND o.status IN (
           'PAID_VERIFYING_FRAUD',
           'MANUAL_FRAUD_REVIEW',
           'FULFILLMENT_IN_PROGRESS',
           'PARTIALLY_FULFILLED',
           'PARTIALLY_REFUNDED',
           'COMPLETED',
           'CANCELLED_REFUNDED'
         )
         AND (
           (o.created_at AT TIME ZONE 'UTC')::date = $1::date
           OR EXISTS (
             SELECT 1 FROM public.payments p2
             WHERE p2.order_id = o.id
               AND p2.status IN ('captured', 'partially_refunded', 'refunded', 'disputed')
               AND (p2.updated_at AT TIME ZONE 'UTC')::date = $1::date
           )
         )
       ORDER BY o.created_at ASC`,
      [targetDateISO, currency],
    );

    return rows.map((row) => ({
      orderId: row.id,
      orderNumber: row.order_number,
      totalCents: assertSafeIntegerCents(toInt(row.total_cents), 'order.total_cents'),
      refundedCents: assertSafeIntegerCents(toInt(row.refunded_cents), 'order.refunded_cents'),
      currency: row.currency as CurrencyISO,
      status: row.status,
      paidAtIso: toIso(row.paid_at),
    }));
  }

  public async listGatewaySettlementsForDate(
    targetDateISO: string,
    currency: CurrencyISO,
  ): Promise<GatewaySettlementRecord[]> {
    const { rows } = await this.db.query<{
      id: string;
      gateway: string;
      settlement_ref: string;
      order_id: string | null;
      payment_id: string | null;
      gateway_payment_id: string | null;
      gross_cents: string | number;
      fee_cents: string | number;
      net_cents: string | number;
      refunded_cents: string | number;
      currency: string;
      settled_at: string | Date;
    }>(
      `SELECT
         id, gateway, settlement_ref, order_id, payment_id, gateway_payment_id,
         gross_cents, fee_cents, net_cents, refunded_cents, currency, settled_at
       FROM public.gateway_settlements
       WHERE settlement_date = $1::date
         AND currency = $2
       ORDER BY settled_at ASC`,
      [targetDateISO, currency],
    );

    return rows.map((r) => ({
      id: r.id,
      gateway: r.gateway as 'stripe' | 'mercadopago',
      settlementRef: r.settlement_ref,
      orderId: r.order_id,
      paymentId: r.payment_id,
      gatewayPaymentId: r.gateway_payment_id,
      grossCents: assertSafeIntegerCents(toInt(r.gross_cents), 'settlement.gross_cents'),
      feeCents: assertSafeIntegerCents(toInt(r.fee_cents), 'settlement.fee_cents'),
      netCents: assertSafeIntegerCents(toInt(r.net_cents), 'settlement.net_cents'),
      refundedCents: assertSafeIntegerCents(toInt(r.refunded_cents), 'settlement.refunded_cents'),
      currency: r.currency as CurrencyISO,
      settledAtIso: toIso(r.settled_at),
    }));
  }

  public async listAcceptedSupplierFulfillmentsForDate(
    targetDateISO: string,
    currency: CurrencyISO,
  ): Promise<FulfillmentCostExpectation[]> {
    const { rows } = await this.db.query<{
      id: string;
      order_id: string;
      supplier_id: string;
      supplier_code: string | null;
      supplier_order_id: string | null;
      status: string;
      cost_total_cents: string | number;
      items_cost_cents: string | number;
      shipping_cents: string | number;
      currency: string;
      updated_at: string | Date;
    }>(
      `SELECT
         fo.id,
         fo.order_id,
         fo.supplier_id,
         s.code AS supplier_code,
         fo.supplier_order_id,
         fo.status,
         fo.cost_total_cents,
         COALESCE((
           SELECT SUM(fi.qty::bigint * fi.snapshot_unit_cost_cents)
           FROM public.fulfillment_items fi
           WHERE fi.fulfillment_order_id = fo.id
         ), 0) AS items_cost_cents,
         fo.shipping_cents,
         fo.currency,
         fo.updated_at
       FROM public.fulfillment_orders fo
       LEFT JOIN public.suppliers s ON s.id = fo.supplier_id
       WHERE fo.fulfillment_type = 'DROPSHIP_SUPPLIER'
         AND fo.supplier_id IS NOT NULL
         AND fo.currency = $2
         AND fo.status IN ('SUPPLIER_ACCEPTED', 'IN_TRANSIT', 'DELIVERED', 'RMA_OPENED')
         AND (fo.created_at AT TIME ZONE 'UTC')::date = $1::date
       ORDER BY fo.created_at ASC`,
      [targetDateISO, currency],
    );

    return rows.map((r) => {
      const explicitCost = toInt(r.cost_total_cents);
      const itemsCost = toInt(r.items_cost_cents);
      const productCost = assertSafeIntegerCents(
        explicitCost > 0 ? explicitCost : itemsCost,
        'fulfillment.product_cost',
      );
      const shippingCost = assertSafeIntegerCents(
        toInt(r.shipping_cents),
        'fulfillment.shipping_cents',
      );
      const totalExpected = assertSafeIntegerCents(
        productCost + shippingCost,
        'fulfillment.expected_total',
      );
      return {
        fulfillmentOrderId: r.id,
        orderId: r.order_id,
        supplierId: r.supplier_id,
        ...(r.supplier_code ? { supplierCode: r.supplier_code } : {}),
        supplierOrderId: r.supplier_order_id,
        status: r.status,
        expectedProductCostCents: productCost,
        expectedShippingCents: shippingCost,
        expectedTotalCents: totalExpected,
        currency: r.currency as CurrencyISO,
        acceptedAtIso: toIso(r.updated_at),
      };
    });
  }

  public async listSupplierInvoicesForDate(
    targetDateISO: string,
    currency: CurrencyISO,
  ): Promise<SupplierInvoiceRecord[]> {
    const { rows } = await this.db.query<{
      id: string;
      supplier_id: string;
      supplier_code: string | null;
      fulfillment_order_id: string | null;
      supplier_order_id: string | null;
      invoice_folio: string;
      cfdi_uuid: string | null;
      billed_cents: string | number;
      shipping_billed_cents: string | number;
      tax_cents: string | number;
      currency: string;
      billed_at: string | Date;
    }>(
      `SELECT
         si.id,
         si.supplier_id,
         s.code AS supplier_code,
         si.fulfillment_order_id,
         si.supplier_order_id,
         si.invoice_folio,
         si.cfdi_uuid,
         si.billed_cents,
         si.shipping_billed_cents,
         si.tax_cents,
         si.currency,
         si.billed_at
       FROM public.supplier_invoices si
       LEFT JOIN public.suppliers s ON s.id = si.supplier_id
       WHERE si.invoice_date = $1::date
         AND si.currency = $2
       ORDER BY si.billed_at ASC`,
      [targetDateISO, currency],
    );

    return rows.map((r) => ({
      id: r.id,
      supplierId: r.supplier_id,
      ...(r.supplier_code ? { supplierCode: r.supplier_code } : {}),
      fulfillmentOrderId: r.fulfillment_order_id,
      supplierOrderId: r.supplier_order_id,
      invoiceFolio: r.invoice_folio,
      cfdiUuid: r.cfdi_uuid,
      billedCents: assertSafeIntegerCents(toInt(r.billed_cents), 'invoice.billed_cents'),
      shippingBilledCents: assertSafeIntegerCents(
        toInt(r.shipping_billed_cents),
        'invoice.shipping_billed_cents',
      ),
      taxCents: assertSafeIntegerCents(toInt(r.tax_cents), 'invoice.tax_cents'),
      currency: r.currency as CurrencyISO,
      billedAtIso: toIso(r.billed_at),
    }));
  }

  public async listLedgerTransactionsForDate(
    targetDateISO: string,
    currency: CurrencyISO,
  ): Promise<LedgerTransactionBalanceRow[]> {
    const { rows } = await this.db.query<{
      transaction_id: string;
      reference_type: string;
      reference_id: string;
      currency: string;
      debit_cents: string | number;
      credit_cents: string | number;
      cash_clearing_debit_cents: string | number;
      revenue_credit_cents: string | number;
      gateway_fees_debit_cents: string | number;
      cogs_supplier_debit_cents: string | number;
      refunds_debit_cents: string | number;
    }>(
      `SELECT
         lt.id AS transaction_id,
         lt.reference_type,
         lt.reference_id,
         lt.currency,
         COALESCE(SUM(CASE WHEN le.direction = 'DEBIT' THEN le.amount_cents ELSE 0 END), 0) AS debit_cents,
         COALESCE(SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount_cents ELSE 0 END), 0) AS credit_cents,
         COALESCE(SUM(CASE WHEN le.account_code = 'CASH_CLEARING' AND le.direction = 'DEBIT' THEN le.amount_cents ELSE 0 END), 0) AS cash_clearing_debit_cents,
         COALESCE(SUM(CASE WHEN le.account_code IN ('REVENUE_HARDWARE', 'REVENUE_SERVICE') AND le.direction = 'CREDIT' THEN le.amount_cents ELSE 0 END), 0) AS revenue_credit_cents,
         COALESCE(SUM(CASE WHEN le.account_code = 'GATEWAY_FEES' AND le.direction = 'DEBIT' THEN le.amount_cents ELSE 0 END), 0) AS gateway_fees_debit_cents,
         COALESCE(SUM(CASE WHEN le.account_code = 'COGS_SUPPLIER' AND le.direction = 'DEBIT' THEN le.amount_cents ELSE 0 END), 0) AS cogs_supplier_debit_cents,
         COALESCE(SUM(CASE WHEN le.account_code = 'REFUNDS_PAYABLE' AND le.direction = 'DEBIT' THEN le.amount_cents ELSE 0 END), 0) AS refunds_debit_cents
       FROM public.ledger_transactions lt
       LEFT JOIN public.ledger_entries le ON le.transaction_id = lt.id
       WHERE lt.currency = $2
         AND (lt.created_at AT TIME ZONE 'UTC')::date = $1::date
       GROUP BY lt.id, lt.reference_type, lt.reference_id, lt.currency
       ORDER BY lt.created_at ASC`,
      [targetDateISO, currency],
    );

    return rows.map((r) => ({
      transactionId: r.transaction_id,
      referenceType: r.reference_type,
      referenceId: r.reference_id,
      currency: r.currency as CurrencyISO,
      debitCents: toInt(r.debit_cents),
      creditCents: toInt(r.credit_cents),
      cashClearingDebitCents: toInt(r.cash_clearing_debit_cents),
      revenueCreditCents: toInt(r.revenue_credit_cents),
      gatewayFeesDebitCents: toInt(r.gateway_fees_debit_cents),
      cogsSupplierDebitCents: toInt(r.cogs_supplier_debit_cents),
      refundsDebitCents: toInt(r.refunds_debit_cents),
    }));
  }

  public async saveReconciliationReport(report: ReconciliationReport): Promise<void> {
    await this.db.query(
      `INSERT INTO public.financial_reconciliation_reports (
         id,
         target_date,
         currency,
         status,
         orders_paid_count,
         orders_paid_cents,
         gateway_settled_gross_cents,
         gateway_fees_cents,
         gateway_settled_net_cents,
         supplier_expected_cost_cents,
         supplier_invoiced_cents,
         ledger_cash_debit_cents,
         ledger_revenue_credit_cents,
         ledger_imbalance_cents,
         discrepancy_cents,
         discrepancies,
         alert_triggered,
         correlation_id,
         created_at
       ) VALUES (
         $1::uuid, $2::date, $3::text, $4::text, $5::integer, $6::bigint,
         $7::bigint, $8::bigint, $9::bigint, $10::bigint, $11::bigint,
         $12::bigint, $13::bigint, $14::bigint, $15::bigint, $16::jsonb,
         $17::boolean, $18::uuid, $19::timestamptz
       )`,
      [
        toDeterministicAuditUuid(report.id),
        report.targetDateISO,
        report.currency,
        report.status,
        report.ordersPaidCount,
        report.ordersPaidCents,
        report.gatewaySettledGrossCents,
        report.gatewayFeesCents,
        report.gatewaySettledNetCents,
        report.supplierExpectedCostCents,
        report.supplierInvoicedCents,
        report.ledgerCashDebitCents,
        report.ledgerRevenueCreditCents,
        report.ledgerImbalanceCents,
        report.discrepancyCents,
        JSON.stringify(report.discrepancies),
        report.alertTriggered,
        toDeterministicAuditUuid(report.correlationId),
        report.executedAtIso,
      ],
    );
  }

  public async listReconciliationReports(limit = 30): Promise<ReconciliationReport[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const { rows } = await this.db.query<{
      id: string;
      target_date: string | Date;
      currency: string;
      status: string;
      orders_paid_count: number;
      orders_paid_cents: string | number;
      gateway_settled_gross_cents: string | number;
      gateway_fees_cents: string | number;
      gateway_settled_net_cents: string | number;
      supplier_expected_cost_cents: string | number;
      supplier_invoiced_cents: string | number;
      ledger_cash_debit_cents: string | number;
      ledger_revenue_credit_cents: string | number;
      ledger_imbalance_cents: string | number;
      discrepancy_cents: string | number;
      discrepancies: unknown;
      alert_triggered: boolean;
      correlation_id: string;
      created_at: string | Date;
    }>(
      `SELECT *
       FROM public.financial_reconciliation_reports
       ORDER BY target_date DESC, created_at DESC
       LIMIT $1`,
      [safeLimit],
    );

    return rows.map((r) => ({
      id: r.id,
      targetDateISO:
        r.target_date instanceof Date
          ? r.target_date.toISOString().slice(0, 10)
          : String(r.target_date).slice(0, 10),
      currency: r.currency as CurrencyISO,
      status: r.status as 'MATCHED' | 'DISCREPANCY_FOUND',
      ordersPaidCount: Number(r.orders_paid_count),
      ordersPaidCents: toInt(r.orders_paid_cents) as MoneyCents,
      gatewaySettledGrossCents: toInt(r.gateway_settled_gross_cents) as MoneyCents,
      gatewayFeesCents: toInt(r.gateway_fees_cents) as MoneyCents,
      gatewaySettledNetCents: toInt(r.gateway_settled_net_cents) as MoneyCents,
      supplierExpectedCostCents: toInt(r.supplier_expected_cost_cents) as MoneyCents,
      supplierInvoicedCents: toInt(r.supplier_invoiced_cents) as MoneyCents,
      ledgerCashDebitCents: toInt(r.ledger_cash_debit_cents) as MoneyCents,
      ledgerRevenueCreditCents: toInt(r.ledger_revenue_credit_cents) as MoneyCents,
      ledgerImbalanceCents: toInt(r.ledger_imbalance_cents),
      discrepancyCents: toInt(r.discrepancy_cents) as MoneyCents,
      discrepancies: parseJsonArray<ReconciliationDiscrepancy>(r.discrepancies),
      alertTriggered: Boolean(r.alert_triggered),
      correlationId: r.correlation_id,
      executedAtIso: toIso(r.created_at),
    }));
  }
}

export class PostgresSupplierHealthObservabilityRepository
  implements SupplierHealthObservabilityRepository
{
  constructor(private readonly db: DbQueryExecutor) {}

  public async listSupplierTelemetry(
    windowMinutes: number,
    now: Date,
  ): Promise<SupplierDispatchTelemetrySample[]> {
    const windowStartIso = new Date(now.getTime() - windowMinutes * 60_000).toISOString();
    const { rows } = await this.db.query<{
      supplier_id: string;
      code: string;
      name: string;
      is_enabled: boolean;
      circuit_state: string | null;
      priority_rank: number | null;
      sla_score: number | null;
      p95_latency_ms: number | null;
      total_dispatches: string | number;
      accepted_dispatches: string | number;
      stock_rejections: string | number;
      http_5xx_or_timeouts: string | number;
    }>(
      `SELECT
         s.id AS supplier_id,
         s.code,
         s.name,
         s.is_enabled,
         COALESCE(sh.circuit_state, 'CLOSED') AS circuit_state,
         COALESCE(sh.priority_rank, 10) AS priority_rank,
         COALESCE(sh.sla_score, 100) AS sla_score,
         COALESCE(sh.p95_latency_ms, 0) AS p95_latency_ms,
         COUNT(fo.id) FILTER (WHERE fo.created_at >= $1::timestamptz) AS total_dispatches,
         COUNT(fo.id) FILTER (
           WHERE fo.created_at >= $1::timestamptz
             AND fo.status IN ('SUPPLIER_ACCEPTED', 'IN_TRANSIT', 'DELIVERED', 'RMA_OPENED')
         ) AS accepted_dispatches,
         COUNT(fo.id) FILTER (
           WHERE fo.created_at >= $1::timestamptz
             AND (
               fo.status IN ('REROUTING_BACKUP_SUPPLIER', 'FAILED_REQUIRES_REFUND')
               OR EXISTS (
                 SELECT 1 FROM public.supplier_purchase_attempts spa
                 WHERE spa.fulfillment_order_id = fo.id
                   AND spa.created_at >= $1::timestamptz
                   AND spa.error_code IN ('OUT_OF_STOCK', 'SUPPLIER_OUT_OF_STOCK', 'INSUFFICIENT_STOCK', 'STOCK_REJECTED')
               )
             )
         ) AS stock_rejections,
         COUNT(fo.id) FILTER (
           WHERE fo.created_at >= $1::timestamptz
             AND EXISTS (
               SELECT 1 FROM public.supplier_purchase_attempts spa
               WHERE spa.fulfillment_order_id = fo.id
                 AND spa.created_at >= $1::timestamptz
                 AND spa.status IN ('FAILED_RETRYABLE', 'FAILED_FINAL')
                 AND COALESCE(spa.error_code, '') NOT IN ('OUT_OF_STOCK', 'SUPPLIER_OUT_OF_STOCK', 'INSUFFICIENT_STOCK', 'STOCK_REJECTED')
             )
         ) AS http_5xx_or_timeouts
       FROM public.suppliers s
       LEFT JOIN public.supplier_health sh ON sh.supplier_id = s.id
       LEFT JOIN public.fulfillment_orders fo
         ON fo.supplier_id = s.id
        AND fo.fulfillment_type = 'DROPSHIP_SUPPLIER'
       WHERE s.adapter_type <> 'LOCAL'
         AND s.code <> 'LOCAL_TIENDA'
       GROUP BY s.id, s.code, s.name, s.is_enabled, sh.circuit_state, sh.priority_rank, sh.sla_score, sh.p95_latency_ms
       ORDER BY COALESCE(sh.priority_rank, 10) ASC, s.code ASC`,
      [windowStartIso],
    );

    return rows.map((r) => ({
      supplierId: r.supplier_id,
      supplierCode: r.code,
      supplierName: r.name,
      isEnabled: Boolean(r.is_enabled),
      totalDispatches: toInt(r.total_dispatches),
      acceptedDispatches: toInt(r.accepted_dispatches),
      postPurchaseStockRejections: toInt(r.stock_rejections),
      http5xxOrTimeouts: toInt(r.http_5xx_or_timeouts),
      p95LatencyMs: toInt(r.p95_latency_ms),
      currentPriorityRank: toInt(r.priority_rank) || 10,
      currentSlaScore: toInt(r.sla_score) || 100,
      currentCircuitState: (r.circuit_state ?? 'CLOSED') as SupplierCircuitState,
    }));
  }

  public async applySupplierHealthState(input: {
    supplierId: string;
    circuitState: SupplierCircuitState;
    rejectionRateBps: number;
    priorityRank: number;
    slaScore: number;
    p95LatencyMs: number;
    evaluatedAtIso: string;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO public.supplier_health (
         supplier_id,
         circuit_state,
         rejection_rate_bps,
         priority_rank,
         sla_score,
         p95_latency_ms,
         last_opened_at,
         last_evaluated_at
       ) VALUES (
         $1::uuid, $2::text, $3::integer, $4::integer, $5::integer, $6::integer,
         CASE WHEN $2::text = 'OPEN' THEN $7::timestamptz ELSE NULL END,
         $7::timestamptz
       )
       ON CONFLICT (supplier_id) DO UPDATE SET
         circuit_state = EXCLUDED.circuit_state,
         rejection_rate_bps = EXCLUDED.rejection_rate_bps,
         priority_rank = EXCLUDED.priority_rank,
         sla_score = EXCLUDED.sla_score,
         p95_latency_ms = EXCLUDED.p95_latency_ms,
         last_opened_at = CASE
           WHEN EXCLUDED.circuit_state = 'OPEN' THEN COALESCE(public.supplier_health.last_opened_at, $7::timestamptz)
           ELSE public.supplier_health.last_opened_at
         END,
         last_evaluated_at = EXCLUDED.last_evaluated_at`,
      [
        input.supplierId,
        input.circuitState,
        Math.min(10_000, Math.max(0, input.rejectionRateBps)),
        Math.min(1000, Math.max(1, input.priorityRank)),
        Math.min(100, Math.max(0, input.slaScore)),
        Math.max(0, input.p95LatencyMs),
        input.evaluatedAtIso,
      ],
    );
  }

  public async recordSlaMetricSnapshot(input: {
    supplierId: string;
    windowStartIso: string;
    windowEndIso: string;
    totalDispatches: number;
    acceptedDispatches: number;
    stockRejections: number;
    http5xxOrTimeouts: number;
    rejectionRateBps: number;
    errorRateBps: number;
    p95LatencyMs: number;
    actionTaken: SupplierHealthAction;
    correlationId: string;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO public.supplier_sla_metrics (
         supplier_id, window_start, window_end,
         total_dispatches, accepted_dispatches, stock_rejections, http_5xx_or_timeouts,
         rejection_rate_bps, error_rate_bps, p95_latency_ms, action_taken, correlation_id
       ) VALUES (
         $1::uuid, $2::timestamptz, $3::timestamptz,
         $4::integer, $5::integer, $6::integer, $7::integer,
         $8::integer, $9::integer, $10::integer, $11::text, $12::uuid
       )`,
      [
        input.supplierId,
        input.windowStartIso,
        input.windowEndIso,
        input.totalDispatches,
        input.acceptedDispatches,
        input.stockRejections,
        input.http5xxOrTimeouts,
        Math.min(10_000, Math.max(0, input.rejectionRateBps)),
        Math.min(10_000, Math.max(0, input.errorRateBps)),
        Math.max(0, input.p95LatencyMs),
        input.actionTaken,
        toDeterministicAuditUuid(input.correlationId),
      ],
    );
  }
}

export class PostgresObservabilityAlertStore implements ObservabilityAlertStore {
  constructor(private readonly db: DbQueryExecutor) {}

  public async saveAlert(record: ObservabilityAlertRecord): Promise<void> {
    await this.db.query(
      `INSERT INTO public.observability_alerts (
         id, severity, category, title, message,
         channels_notified, delivery_results, metadata, correlation_id, created_at
       ) VALUES (
         $1::uuid, $2::text, $3::text, $4::text, $5::text,
         $6::jsonb, $7::jsonb, $8::jsonb, $9::uuid, $10::timestamptz
       )`,
      [
        toDeterministicAuditUuid(record.id),
        record.severity,
        record.category,
        record.title,
        record.message,
        JSON.stringify(record.channelsNotified),
        JSON.stringify(record.deliveryResults),
        JSON.stringify(record.metadata),
        toDeterministicAuditUuid(record.correlationId),
        record.createdAtIso,
      ],
    );
  }

  public async listRecentAlerts(limit = 50): Promise<ObservabilityAlertRecord[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const { rows } = await this.db.query<{
      id: string;
      severity: string;
      category: string;
      title: string;
      message: string;
      channels_notified: unknown;
      delivery_results: unknown;
      metadata: unknown;
      correlation_id: string;
      acknowledged_at: string | Date | null;
      acknowledged_by: string | null;
      created_at: string | Date;
    }>(
      `SELECT *
       FROM public.observability_alerts
       ORDER BY created_at DESC
       LIMIT $1`,
      [safeLimit],
    );

    return rows.map((r) => ({
      id: r.id,
      severity: r.severity as ObservabilityAlertRecord['severity'],
      category: r.category as ObservabilityAlertRecord['category'],
      title: r.title,
      message: r.message,
      channelsNotified: parseJsonArray<string>(r.channels_notified),
      deliveryResults: parseJsonArray<ObservabilityAlertRecord['deliveryResults'][number]>(
        r.delivery_results,
      ),
      metadata: parseJsonObject(r.metadata),
      correlationId: r.correlation_id,
      acknowledgedAtIso: r.acknowledged_at ? toIso(r.acknowledged_at) : null,
      acknowledgedBy: r.acknowledged_by,
      createdAtIso: toIso(r.created_at),
    }));
  }

  public async acknowledgeAlert(
    alertId: string,
    staffId: string,
    atIso: string,
  ): Promise<ObservabilityAlertRecord | null> {
    const { rows } = await this.db.query<{
      id: string;
      severity: string;
      category: string;
      title: string;
      message: string;
      channels_notified: unknown;
      delivery_results: unknown;
      metadata: unknown;
      correlation_id: string;
      acknowledged_at: string | Date | null;
      acknowledged_by: string | null;
      created_at: string | Date;
    }>(
      `UPDATE public.observability_alerts
       SET acknowledged_at = $2::timestamptz,
           acknowledged_by = $3::uuid
       WHERE id = $1::uuid
       RETURNING *`,
      [alertId, atIso, toDeterministicAuditUuid(staffId)],
    );

    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id,
      severity: r.severity as ObservabilityAlertRecord['severity'],
      category: r.category as ObservabilityAlertRecord['category'],
      title: r.title,
      message: r.message,
      channelsNotified: parseJsonArray<string>(r.channels_notified),
      deliveryResults: parseJsonArray<ObservabilityAlertRecord['deliveryResults'][number]>(
        r.delivery_results,
      ),
      metadata: parseJsonObject(r.metadata),
      correlationId: r.correlation_id,
      acknowledgedAtIso: r.acknowledged_at ? toIso(r.acknowledged_at) : null,
      acknowledgedBy: r.acknowledged_by,
      createdAtIso: toIso(r.created_at),
    };
  }
}

export class PostgresObservabilityAuditPort implements ObservabilityAuditPort {
  constructor(private readonly db: DbQueryExecutor) {}

  public async writeAuditLog(
    entry: Parameters<ObservabilityAuditPort['writeAuditLog']>[0],
  ): Promise<void> {
    await insertAuditLog(this.db, {
      actorId: entry.actorId ? toDeterministicAuditUuid(entry.actorId) : null,
      actorRole: entry.actorRole ?? 'system',
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      beforeState: entry.beforeState ?? null,
      afterState: entry.afterState ?? null,
      correlationId: toDeterministicAuditUuid(entry.correlationId),
    });
  }
}
