import { z } from 'zod';
import {
  OrderRealtimeEventSchema,
  PublicCatalogAvailabilityEventSchema,
  RepairRealtimeEventSchema,
  ValidationError,
  type OrderRealtimeEvent,
  type PublicCatalogAvailabilityEvent,
  type RepairRealtimeEvent,
} from './contracts/index.js';

export type RealtimeConnectionState = 'live' | 'reconnecting';

export interface RealtimeChannelLike {
  on(
    type: 'broadcast',
    filter: { event: string },
    callback: (message: { payload?: unknown }) => void
  ): RealtimeChannelLike;
  subscribe(callback?: (status: string, err?: Error) => void): RealtimeChannelLike;
}

export interface RealtimeCapableClient {
  channel(name: string, opts?: { config?: { private?: boolean } }): RealtimeChannelLike;
  removeChannel(channel: RealtimeChannelLike): Promise<unknown>;
}

export interface RealtimeSubscription {
  topic: string;
  unsubscribe(): Promise<void>;
}

export interface PrivateOrderSubscriptionOptions {
  onConnectionStateChange?: (state: RealtimeConnectionState) => void;
  resyncOnReconnect?: (orderId: string) => Promise<OrderRealtimeEvent | null>;
  onValidationError?: (error: Error) => void;
}

export interface PrivateRepairSubscriptionOptions {
  onConnectionStateChange?: (state: RealtimeConnectionState) => void;
  resyncOnReconnect?: (ticketId: string) => Promise<RepairRealtimeEvent | null>;
  onValidationError?: (error: Error) => void;
}

export interface PublicCatalogSubscriptionOptions {
  onConnectionStateChange?: (state: RealtimeConnectionState) => void;
  onValidationError?: (error: Error) => void;
}

function handleChannelLifecycle<T>(
  status: string,
  hasSubscribedOnce: { value: boolean },
  onStateChange: ((state: RealtimeConnectionState) => void) | undefined,
  resyncFn: (() => Promise<T | null>) | undefined,
  emitValidated: (raw: unknown) => void
): void {
  if (status === 'SUBSCRIBED') {
    const isReconnect = hasSubscribedOnce.value;
    hasSubscribedOnce.value = true;
    onStateChange?.('live');
    if (isReconnect && resyncFn) {
      void resyncFn().then((fresh) => {
        if (fresh !== null) {
          emitValidated(fresh);
        }
      });
    }
    return;
  }

  if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
    onStateChange?.('reconnecting');
  }
}

/**
 * Suscripción Realtime privada y autorizada para progreso de orden (R-DB-03, R-DB-04).
 * Valida estrictamente cero PII (OrderRealtimeEventSchema.strict()) y re-sincroniza al reconectar.
 */
export function subscribeToPrivateOrderChannel(
  client: RealtimeCapableClient,
  orderId: string,
  onEvent: (evt: OrderRealtimeEvent) => void,
  options: PrivateOrderSubscriptionOptions = {}
): RealtimeSubscription {
  const parsedId = z.string().uuid().safeParse(orderId);
  if (!parsedId.success) {
    throw new ValidationError('orderId debe ser un UUID válido para suscripción Realtime');
  }

  const topic = `order:${parsedId.data}:status`;
  const hasSubscribedOnce = { value: false };

  const emitValidated = (rawPayload: unknown): void => {
    const parsed = OrderRealtimeEventSchema.safeParse(rawPayload);
    if (!parsed.success) {
      options.onValidationError?.(
        new ValidationError('Payload Realtime inválido o con campos no permitidos (R-DB-04)', {
          issues: parsed.error.issues,
        })
      );
      return;
    }
    onEvent(parsed.data);
  };

  const resyncOrder = options.resyncOnReconnect;
  const channel = client.channel(topic, { config: { private: true } });

  channel
    .on('broadcast', { event: 'order_status_updated' }, (message) => {
      emitValidated(message.payload);
    })
    .subscribe((status) => {
      handleChannelLifecycle(
        status,
        hasSubscribedOnce,
        options.onConnectionStateChange,
        resyncOrder ? () => resyncOrder(parsedId.data) : undefined,
        emitValidated
      );
    });

  return {
    topic,
    async unsubscribe(): Promise<void> {
      await client.removeChannel(channel);
    },
  };
}

/**
 * Suscripción Realtime privada para tablero de taller de reparaciones (R-DB-04).
 */
export function subscribeToPrivateRepairChannel(
  client: RealtimeCapableClient,
  ticketId: string,
  onEvent: (evt: RepairRealtimeEvent) => void,
  options: PrivateRepairSubscriptionOptions = {}
): RealtimeSubscription {
  const parsedId = z.string().uuid().safeParse(ticketId);
  if (!parsedId.success) {
    throw new ValidationError('ticketId debe ser un UUID válido para suscripción Realtime');
  }

  const topic = `repair:${parsedId.data}:status`;
  const hasSubscribedOnce = { value: false };

  const emitValidated = (rawPayload: unknown): void => {
    const parsed = RepairRealtimeEventSchema.safeParse(rawPayload);
    if (!parsed.success) {
      options.onValidationError?.(
        new ValidationError('Payload Realtime de reparación inválido o con PII prohibida', {
          issues: parsed.error.issues,
        })
      );
      return;
    }
    onEvent(parsed.data);
  };

  const resyncRepair = options.resyncOnReconnect;
  const channel = client.channel(topic, { config: { private: true } });

  channel
    .on('broadcast', { event: 'repair_ticket_updated' }, (message) => {
      emitValidated(message.payload);
    })
    .subscribe((status) => {
      handleChannelLifecycle(
        status,
        hasSubscribedOnce,
        options.onConnectionStateChange,
        resyncRepair ? () => resyncRepair(parsedId.data) : undefined,
        emitValidated
      );
    });

  return {
    topic,
    async unsubscribe(): Promise<void> {
      await client.removeChannel(channel);
    },
  };
}

/**
 * Canal público de disponibilidad y precio al público (cero PII, cero costos de proveedor).
 */
export function subscribeToPublicCatalogChannel(
  client: RealtimeCapableClient,
  onEvent: (evt: PublicCatalogAvailabilityEvent) => void,
  options: PublicCatalogSubscriptionOptions = {}
): RealtimeSubscription {
  const topic = 'public:catalog';
  const hasSubscribedOnce = { value: false };

  const channel = client.channel(topic, { config: { private: false } });

  channel
    .on('broadcast', { event: 'catalog_availability_updated' }, (message) => {
      const parsed = PublicCatalogAvailabilityEventSchema.safeParse(message.payload);
      if (!parsed.success) {
        options.onValidationError?.(
          new ValidationError('Payload de catálogo Realtime inválido', {
            issues: parsed.error.issues,
          })
        );
        return;
      }
      onEvent(parsed.data);
    })
    .subscribe((status) => {
      handleChannelLifecycle<PublicCatalogAvailabilityEvent>(
        status,
        hasSubscribedOnce,
        options.onConnectionStateChange,
        undefined,
        () => undefined
      );
    });

  return {
    topic,
    async unsubscribe(): Promise<void> {
      await client.removeChannel(channel);
    },
  };
}
