import { z } from 'zod';
import {
  CurrencyISOSchema,
  DomainError,
  InvalidStateTransitionError,
  LedgerAccountSchema,
  MoneyCentsSchema,
  PaymentGatewaySchema,
  UnbalancedLedgerError,
  ValidationError,
} from '../contracts/index.js';
import type { DbQueryExecutor } from '../client.js';

export const CommitPaymentInputSchema = z.object({
  provider: PaymentGatewaySchema,
  providerEventId: z.string().min(1),
  orderId: z.string().uuid(),
  amountCents: MoneyCentsSchema,
  currency: CurrencyISOSchema,
  rawPayload: z.record(z.unknown()).default({}),
});

export type CommitPaymentInput = z.input<typeof CommitPaymentInputSchema>;

export const CommitPaymentResultSchema = z.object({
  already_processed: z.boolean(),
  order_id: z.string().uuid(),
  ledger_transaction_id: z.string().uuid().optional(),
  outbox_event_id: z.string().uuid().optional(),
});

export type CommitPaymentResult = z.infer<typeof CommitPaymentResultSchema>;

export const BalancedLedgerEntryInputSchema = z.object({
  accountCode: LedgerAccountSchema,
  direction: z.enum(['DEBIT', 'CREDIT']),
  amountCents: z
    .number()
    .int('Monto contable debe ser entero en centavos')
    .positive('Cada asiento contable debe ser mayor a 0 centavos'),
});

export const BalancedLedgerTxInputSchema = z.object({
  referenceType: z.string().min(1),
  referenceId: z.string().min(1),
  currency: CurrencyISOSchema,
  correlationId: z.string().uuid(),
  entries: z.array(BalancedLedgerEntryInputSchema).min(2),
});

export type BalancedLedgerTxInput = z.input<typeof BalancedLedgerTxInputSchema>;

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === 'object' && err !== null && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}

export async function commitPaymentAndEmitOutbox(
  executor: DbQueryExecutor,
  rawInput: CommitPaymentInput
): Promise<CommitPaymentResult> {
  const parsed = CommitPaymentInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ValidationError('Parámetros inválidos en commitPaymentAndEmitOutbox', {
      issues: parsed.error.issues,
    });
  }

  const { provider, providerEventId, orderId, amountCents, currency, rawPayload } = parsed.data;

  try {
    if (executor.rpc) {
      const result = await executor.rpc<unknown>('commit_payment_and_emit_outbox', {
        p_provider: provider,
        p_provider_event_id: providerEventId,
        p_order_id: orderId,
        p_amount_cents: amountCents,
        p_currency: currency,
        p_raw_payload: rawPayload,
      });
      return CommitPaymentResultSchema.parse(result);
    }

    const { rows } = await executor.query<{ result: unknown }>(
      'SELECT public.commit_payment_and_emit_outbox($1::text, $2::text, $3::uuid, $4::bigint, $5::text, $6::jsonb) AS result',
      [provider, providerEventId, orderId, amountCents, currency, JSON.stringify(rawPayload)]
    );
    const first = rows[0];
    if (!first) {
      throw new Error('commit_payment_and_emit_outbox no retornó resultado');
    }
    return CommitPaymentResultSchema.parse(first.result);
  } catch (err) {
    const message = extractErrorMessage(err);
    if (message.includes('PAYMENT_AMOUNT_MISMATCH')) {
      throw new DomainError('PAYMENT_AMOUNT_MISMATCH', message, 409);
    }
    if (message.includes('INVALID_STATE_TRANSITION')) {
      throw new InvalidStateTransitionError(message);
    }
    throw err;
  }
}

export async function recordBalancedLedgerTransaction(
  executor: DbQueryExecutor,
  rawInput: BalancedLedgerTxInput
): Promise<string> {
  const parsed = BalancedLedgerTxInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ValidationError('Transacción contable inválida', {
      issues: parsed.error.issues,
    });
  }

  const { referenceType, referenceId, currency, correlationId, entries } = parsed.data;

  let debitSum = 0;
  let creditSum = 0;
  for (const entry of entries) {
    if (entry.direction === 'DEBIT') {
      debitSum += entry.amountCents;
    } else {
      creditSum += entry.amountCents;
    }
  }

  if (debitSum <= 0 || debitSum !== creditSum) {
    throw new UnbalancedLedgerError(
      `Transacción contable desbalanceada (R-PAY-04): DEBIT=${debitSum} vs CREDIT=${creditSum}`,
      { debitSum, creditSum }
    );
  }

  if (executor.rpc) {
    const txId = await executor.rpc<string>('record_balanced_ledger_tx', {
      p_reference_type: referenceType,
      p_reference_id: referenceId,
      p_currency: currency,
      p_correlation_id: correlationId,
      p_entries: entries,
    });
    return z.string().uuid().parse(txId);
  }

  const { rows } = await executor.query<{ tx_id: string }>(
    'SELECT public.record_balanced_ledger_tx($1::text, $2::text, $3::text, $4::uuid, $5::jsonb) AS tx_id',
    [referenceType, referenceId, currency, correlationId, JSON.stringify(entries)]
  );
  return z.string().uuid().parse(rows[0]?.tx_id);
}
