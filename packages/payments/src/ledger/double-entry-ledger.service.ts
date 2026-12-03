import {
  BalancedLedgerTransactionSchema,
  type LedgerAccount,
  type LedgerDirection,
  type MoneyCents,
  type StorefrontCurrency,
} from '@repo/contracts';
import {
  UnbalancedLedgerError,
  recordBalancedLedgerTransaction as persistBalancedLedgerTx,
  type DbQueryExecutor,
} from '@repo/db';

export interface LedgerEntryInput {
  accountCode: LedgerAccount;
  direction: LedgerDirection;
  amountCents: MoneyCents;
}

export interface BalancedLedgerInput {
  referenceType: string;
  referenceId: string;
  currency: StorefrontCurrency;
  correlationId: string;
  entries: LedgerEntryInput[];
}

/**
 * R-PAY-04: Libro contable de doble partida.
 * Toda transacción debe sumar exactamente cero (SUM(DEBIT) === SUM(CREDIT)) en centavos enteros.
 */
export class DoubleEntryLedgerService {
  constructor(private readonly db?: DbQueryExecutor | undefined) {}

  public validateBalancedTransaction(tx: BalancedLedgerInput): void {
    const parsed = BalancedLedgerTransactionSchema.safeParse({
      referenceType: tx.referenceType,
      referenceId: tx.referenceId,
      currency: tx.currency,
      entries: tx.entries,
    });
    if (!parsed.success) {
      throw new UnbalancedLedgerError(
        parsed.error.issues.map((i) => i.message).join('; '),
        { referenceType: tx.referenceType, referenceId: tx.referenceId },
      );
    }
  }

  public async recordBalancedTransaction(tx: BalancedLedgerInput): Promise<string> {
    this.validateBalancedTransaction(tx);

    if (!this.db) {
      return `ltx_mem_${tx.referenceId}`;
    }

    return persistBalancedLedgerTx(this.db, {
      referenceType: tx.referenceType,
      referenceId: tx.referenceId,
      currency: tx.currency,
      correlationId: tx.correlationId,
      entries: tx.entries.map((e) => ({
        accountCode: e.accountCode as Parameters<typeof persistBalancedLedgerTx>[1]['entries'][number]['accountCode'],
        direction: e.direction,
        amountCents: e.amountCents as unknown as Parameters<typeof persistBalancedLedgerTx>[1]['entries'][number]['amountCents'],
      })),
    });
  }
}
