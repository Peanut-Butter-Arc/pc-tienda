import { EventEmitter } from 'node:events';
import { RealtimeEvent } from '../contracts';

type RealtimeListener = (event: RealtimeEvent) => void;

class SandboxRealtimeBus {
  private emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(200);
  }

  publish(event: RealtimeEvent): void {
    this.emitter.emit(event.channel, event);
  }

  subscribe(channel: string, listener: RealtimeListener): () => void {
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }
}

const globalForBus = globalThis as unknown as {
  __pcTiendaRealtimeBus?: SandboxRealtimeBus;
};

export const realtimeBus =
  globalForBus.__pcTiendaRealtimeBus ?? new SandboxRealtimeBus();

globalForBus.__pcTiendaRealtimeBus = realtimeBus;
