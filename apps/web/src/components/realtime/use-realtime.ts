'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  FulfillmentStatusDTO,
  MasterProductDTO,
  OrderStatusDTO,
  PublicAvailabilityEvent,
  RealtimeEvent,
  RepairTicketDTO,
} from '@/lib/contracts';
import {
  createSupabaseBrowserClient,
  isSupabaseClientConfigured,
} from '@/lib/supabase/client';

export type RealtimeConnectionState = 'connecting' | 'live' | 'reconnecting';

/**
 * R-DB-04: Hook React para disponibilidad del catálogo en tiempo real.
 * Usa Supabase Realtime WebSockets si está configurado y degrada a SSE local en sandbox.
 */
export function useRealtimeAvailability(initialProducts: MasterProductDTO[]) {
  const [products, setProducts] = useState<MasterProductDTO[]>(initialProducts);
  const [connectionState, setConnectionState] = useState<RealtimeConnectionState>('reconnecting');
  const [lastPulseAt, setLastPulseAt] = useState<string | null>(null);
  const hasConnectedOnce = useRef(false);

  const resyncCatalog = useCallback(async () => {
    try {
      const currentIds = initialProducts.map((p) => p.id).slice(0, 80);
      const url =
        currentIds.length > 0
          ? `/api/catalog?ids=${encodeURIComponent(currentIds.join(','))}`
          : '/api/catalog';
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { products?: MasterProductDTO[] };
      if (Array.isArray(data.products) && data.products.length > 0) {
        const byId = new Map(data.products.map((item) => [item.id, item]));
        setProducts((prev) => prev.map((item) => byId.get(item.id) ?? item));
      }
    } catch {
      // Silencioso; el canal reintentará
    }
  }, [initialProducts]);

  useEffect(() => {
    setProducts(initialProducts);
  }, [initialProducts]);

  useEffect(() => {
    if (isSupabaseClientConfigured()) {
      const supabase = createSupabaseBrowserClient();
      const channel = supabase
        .channel('public:catalog-availability')
        .on('broadcast', { event: 'catalog_availability_batch' }, (msg) => {
          const payload = msg.payload as {
            emittedAtIso?: string;
            events?: Array<{
              masterProductId: string;
              availabilityStatus: 'IN_STOCK' | 'OUT_OF_STOCK';
              displayPriceCents: number;
            }>;
          };
          if (payload.emittedAtIso) {
            setLastPulseAt(payload.emittedAtIso);
          }
          if (Array.isArray(payload.events) && payload.events.length > 0) {
            void resyncCatalog();
          }
        })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            setConnectionState('live');
            if (hasConnectedOnce.current) {
              void resyncCatalog();
            }
            hasConnectedOnce.current = true;
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            setConnectionState('reconnecting');
          }
        });

      return () => {
        void supabase.removeChannel(channel);
      };
    }

    const es = new EventSource('/api/realtime/stream?channel=public:catalog');

    es.addEventListener('connected', () => {
      setConnectionState('live');
      if (hasConnectedOnce.current) {
        void resyncCatalog();
      }
      hasConnectedOnce.current = true;
    });

    es.addEventListener('message', (rawEvent) => {
      try {
        const parsed = JSON.parse((rawEvent as MessageEvent<string>).data) as RealtimeEvent;
        if (parsed.type === 'CATALOG_AVAILABILITY_UPDATED') {
          const delta: PublicAvailabilityEvent = parsed.payload;
          setLastPulseAt(delta.updatedAt);
          setProducts((prev) =>
            prev.map((item) =>
              item.id === delta.productId
                ? {
                    ...item,
                    localAvailableQty: delta.localAvailableQty,
                    dropshipAvailableQty: delta.dropshipAvailableQty,
                    availabilityStatus: delta.availabilityStatus,
                    retailPriceCents: delta.retailPriceCents,
                    isSellable: delta.isSellable,
                    updatedAt: delta.updatedAt,
                  }
                : item,
            ),
          );
        }
      } catch {
        // Ignorar payload inválido
      }
    });

    es.onerror = () => {
      setConnectionState('reconnecting');
    };

    return () => {
      es.close();
    };
  }, [resyncCatalog]);

  return { products, connectionState, lastPulseAt, resyncCatalog };
}

/**
 * R-DB-03 / R-DB-04: Hook React para tracking privado de órdenes y sub-órdenes.
 */
export function useRealtimeOrderTracker(
  orderId: string,
  initialOrder: OrderStatusDTO | null,
  initialSubOrders: FulfillmentStatusDTO[],
) {
  const [order, setOrder] = useState<OrderStatusDTO | null>(initialOrder);
  const [subOrders, setSubOrders] = useState<FulfillmentStatusDTO[]>(initialSubOrders);
  const [connectionState, setConnectionState] = useState<RealtimeConnectionState>('reconnecting');
  const [error, setError] = useState<string | null>(null);
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);

  const resyncOrder = useCallback(async () => {
    if (!orderId) return;
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        setError(`No autorizado o no encontrado (${res.status})`);
        return;
      }
      const data = (await res.json()) as {
        order: OrderStatusDTO;
        fulfillments: FulfillmentStatusDTO[];
      };
      setOrder(data.order);
      setSubOrders(data.fulfillments);
      setError(null);
    } catch {
      setError('Error de red al sincronizar orden.');
    }
  }, [orderId]);

  useEffect(() => {
    if (!orderId) return;

    if (isSupabaseClientConfigured()) {
      const supabase = createSupabaseBrowserClient();
      const channel = supabase
        .channel(`private:orders:${orderId}`, { config: { private: true } })
        .on('broadcast', { event: 'fulfillment_status_changed' }, (msg) => {
          const payload = msg.payload as { emittedAtIso?: string };
          if (payload.emittedAtIso) setLastEventAt(payload.emittedAtIso);
          void resyncOrder();
        })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            setConnectionState('live');
            void resyncOrder();
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            setConnectionState('reconnecting');
          }
        });

      return () => {
        void supabase.removeChannel(channel);
      };
    }

    const es = new EventSource(
      `/api/realtime/stream?channel=${encodeURIComponent(`order:${orderId}`)}`,
    );

    es.addEventListener('connected', () => {
      setConnectionState('live');
      void resyncOrder();
    });

    es.addEventListener('message', (rawEvent) => {
      try {
        const parsed = JSON.parse((rawEvent as MessageEvent<string>).data) as RealtimeEvent;
        if (parsed.type === 'ORDER_STATUS_UPDATED' && parsed.payload.orderId === orderId) {
          setLastEventAt(parsed.payload.updatedAt);
          void resyncOrder();
        }
      } catch {
        // Ignorar
      }
    });

    es.onerror = () => {
      setConnectionState('reconnecting');
    };

    return () => {
      es.close();
    };
  }, [orderId, resyncOrder]);

  return { order, subOrders, connectionState, error, lastEventAt, resyncOrder };
}

/**
 * R-DB-03 / R-DB-04: Hook React para el tablero en tiempo real del taller de reparaciones.
 */
export function useRealtimeRepairBoard(
  ticketId: string,
  initialTicket: RepairTicketDTO | null,
) {
  const [ticket, setTicket] = useState<RepairTicketDTO | null>(initialTicket);
  const [connectionState, setConnectionState] = useState<RealtimeConnectionState>('reconnecting');
  const [error, setError] = useState<string | null>(null);
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);

  const resyncTicket = useCallback(async () => {
    if (!ticketId) return;
    try {
      const res = await fetch(`/api/repair/${encodeURIComponent(ticketId)}`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        setError(`Sin acceso al ticket (${res.status})`);
        return;
      }
      const data = (await res.json()) as { ticket: RepairTicketDTO };
      setTicket(data.ticket);
      setError(null);
    } catch {
      setError('Error de red al sincronizar tablero del taller.');
    }
  }, [ticketId]);

  useEffect(() => {
    if (!ticketId) return;

    if (isSupabaseClientConfigured()) {
      const supabase = createSupabaseBrowserClient();
      const channel = supabase
        .channel(`private:repairs:${ticketId}`, { config: { private: true } })
        .on('broadcast', { event: 'repair_parts_updated' }, (msg) => {
          const payload = msg.payload as { emittedAtIso?: string };
          if (payload.emittedAtIso) setLastEventAt(payload.emittedAtIso);
          void resyncTicket();
        })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            setConnectionState('live');
            void resyncTicket();
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            setConnectionState('reconnecting');
          }
        });

      return () => {
        void supabase.removeChannel(channel);
      };
    }

    const es = new EventSource(
      `/api/realtime/stream?channel=${encodeURIComponent(`repair:${ticketId}`)}`,
    );

    es.addEventListener('connected', () => {
      setConnectionState('live');
      void resyncTicket();
    });

    es.addEventListener('message', (rawEvent) => {
      try {
        const parsed = JSON.parse((rawEvent as MessageEvent<string>).data) as RealtimeEvent;
        if (parsed.type === 'REPAIR_TICKET_UPDATED' && parsed.payload.ticketId === ticketId) {
          setLastEventAt(parsed.payload.updatedAt);
          void resyncTicket();
        }
      } catch {
        // Ignorar
      }
    });

    es.onerror = () => {
      setConnectionState('reconnecting');
    };

    return () => {
      es.close();
    };
  }, [ticketId, resyncTicket]);

  return { ticket, setTicket, connectionState, error, lastEventAt, resyncTicket };
}
