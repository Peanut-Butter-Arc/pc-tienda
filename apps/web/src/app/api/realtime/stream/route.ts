import { NextRequest } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import { DomainError } from '@/lib/contracts';
import { getRequestCorrelationId, getRequestSession, jsonErrorResponse } from '@/lib/http';
import { realtimeBus } from '@/lib/sandbox/realtime-bus';

/**
 * R-DB-03 & R-DB-04: Canal Realtime SSE segregado por autorización (Zero PII Broadcast).
 * - public:catalog -> público, solo stock/precio sin PII
 * - order:<id> -> requiere titular de la orden o staff con MFA
 * - repair:<id> -> requiere titular del ticket o staff con MFA
 */
export async function GET(req: NextRequest) {
  const correlationId = await getRequestCorrelationId();
  try {
    const channel = req.nextUrl.searchParams.get('channel') ?? 'public:catalog';
    const session = await getRequestSession();

    if (channel === 'public:catalog') {
      // Público permitido: los eventos en public:catalog jamás llevan PII
    } else if (channel.startsWith('order:')) {
      const orderId = channel.slice('order:'.length);
      const found = await bffClient.orders.getWithFulfillments(orderId, session);
      if (!found) {
        throw new DomainError('NOT_FOUND', 'Orden no encontrada para canal Realtime', 404);
      }
    } else if (channel.startsWith('repair:')) {
      const ticketId = channel.slice('repair:'.length);
      const found = await bffClient.repair.getTicket(ticketId, session);
      if (!found) {
        throw new DomainError('NOT_FOUND', 'Ticket no encontrado para canal Realtime', 404);
      }
    } else {
      throw new DomainError('VALIDATION_ERROR', `Canal Realtime desconocido: ${channel}`, 400);
    }

    const encoder = new TextEncoder();
    let cleanup: (() => void) | null = null;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const sendChunk = (eventName: string, data: unknown) => {
          const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
          controller.enqueue(encoder.encode(payload));
        };

        sendChunk('connected', { channel, correlationId, at: new Date().toISOString() });

        const unsubscribe = realtimeBus.subscribe(channel, (evt) => {
          try {
            sendChunk('message', evt);
          } catch {
            // Ignorar si el stream ya cerró
          }
        });

        const heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(`: keepalive ${Date.now()}\n\n`));
          } catch {
            clearInterval(heartbeat);
          }
        }, 20_000);

        cleanup = () => {
          clearInterval(heartbeat);
          unsubscribe();
        };

        req.signal.addEventListener('abort', () => {
          cleanup?.();
          try {
            controller.close();
          } catch {
            // Ya cerrado
          }
        });
      },
      cancel() {
        cleanup?.();
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'x-correlation-id': correlationId,
      },
    });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
