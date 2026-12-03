import { z } from 'zod';
import {
  InsufficientStockError,
  InvalidStateTransitionError,
  ValidationError,
} from '../contracts/index.js';
import type { DbQueryExecutor } from '../client.js';

export const ReserveItemInputSchema = z.object({
  masterProductId: z.string().uuid(),
  qty: z.number().int().positive(),
  sourceType: z.enum(['LOCAL', 'DROPSHIP']).default('LOCAL'),
  supplierId: z.string().uuid().nullable().optional(),
});

export const ReserveInventoryInputSchema = z.object({
  orderId: z.string().uuid(),
  items: z.array(ReserveItemInputSchema).min(1),
  ttlMinutes: z.number().int().min(1).max(120).default(15),
});

export type ReserveInventoryInput = z.input<typeof ReserveInventoryInputSchema>;

export const ReserveInventoryResultSchema = z.object({
  order_id: z.string().uuid(),
  expires_at: z.string(),
  reservations: z.array(
    z.object({
      reservation_id: z.string().uuid(),
      master_product_id: z.string().uuid(),
      source_type: z.enum(['LOCAL', 'DROPSHIP']),
      qty: z.number().int().positive(),
      expires_at: z.string(),
    })
  ),
});

export type ReserveInventoryResult = z.infer<typeof ReserveInventoryResultSchema>;

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === 'object' && err !== null && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}

function mapReserveError(err: unknown): never {
  const message = extractErrorMessage(err);
  if (message.includes('INSUFFICIENT_STOCK')) {
    throw new InsufficientStockError(message);
  }
  if (message.includes('INVALID_STATE_TRANSITION') || message.includes('RESERVATION_ALREADY_ACTIVE')) {
    throw new InvalidStateTransitionError(message);
  }
  throw err;
}

export async function reserveInventoryAtomic(
  executor: DbQueryExecutor,
  rawInput: ReserveInventoryInput
): Promise<ReserveInventoryResult> {
  const parsed = ReserveInventoryInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ValidationError('Parámetros inválidos en reserveInventoryAtomic', {
      issues: parsed.error.issues,
    });
  }

  const { orderId, items, ttlMinutes } = parsed.data;
  const serializedItems = items.map((item) => ({
    master_product_id: item.masterProductId,
    qty: item.qty,
    source_type: item.sourceType,
    supplier_id: item.supplierId ?? null,
  }));

  try {
    if (executor.rpc) {
      const result = await executor.rpc<unknown>('reserve_inventory_atomic', {
        p_order_id: orderId,
        p_items: serializedItems,
        p_ttl_minutes: ttlMinutes,
      });
      return ReserveInventoryResultSchema.parse(result);
    }

    const { rows } = await executor.query<{ result: unknown }>(
      'SELECT public.reserve_inventory_atomic($1::uuid, $2::jsonb, $3::integer) AS result',
      [orderId, JSON.stringify(serializedItems), ttlMinutes]
    );
    const first = rows[0];
    if (!first) {
      throw new Error('reserve_inventory_atomic no retornó resultado');
    }
    return ReserveInventoryResultSchema.parse(first.result);
  } catch (err) {
    mapReserveError(err);
  }
}

export async function releaseExpiredReservations(
  executor: DbQueryExecutor,
  batchLimit = 100
): Promise<number> {
  const parsedLimit = z.number().int().min(1).max(1000).safeParse(batchLimit);
  if (!parsedLimit.success) {
    throw new ValidationError('batchLimit fuera de rango (1..1000)', {
      issues: parsedLimit.error.issues,
    });
  }

  if (executor.rpc) {
    const released = await executor.rpc<number>('release_expired_reservations', {
      p_batch_limit: parsedLimit.data,
    });
    return z.number().int().nonnegative().parse(released);
  }

  const { rows } = await executor.query<{ released: number }>(
    'SELECT public.release_expired_reservations($1::integer) AS released',
    [parsedLimit.data]
  );
  return z.number().int().nonnegative().parse(rows[0]?.released ?? 0);
}
