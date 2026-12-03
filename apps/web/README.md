# `apps/web` — Fase 4 (Equipo 1: Storefront, PC Builder, Portales Realtime y BFF)

Implementación aislada de **Equipo 1** conforme a [paper-maestro-pc-tienda-y-reparacion.md](../../paper-maestro-pc-tienda-y-reparacion.md), lista para ejecutarse en modo **Sandbox Local** (MXN, CT Internacional `01A`/`09A`/`14A`, Realtime SSE `< 500ms`) y conectarse después a los paquetes `@repo/*` del monorepo.

## Comandos principales

```bash
cd apps/web
corepack pnpm install
corepack pnpm dev       # Servidor Next.js 16.4.6 en http://localhost:3000
corepack pnpm typecheck # Verificación estricta TypeScript
corepack pnpm test      # Suite Vitest (dominio, concurrencia, webhooks, seguridad, taller)
corepack pnpm build     # Compilación de producción
```

> En Windows PowerShell, si la política de ejecución bloquea `.ps1`, ejecuta `cmd /c "corepack pnpm dev"` (o `corepack.cmd pnpm dev`).

## Rutas implementadas

- **Storefront:** `/` (catálogo reactivo), `/productos/[slug]`, `/armar-pc` (PC Builder con validación eléctrica y física dual UI+BFF), `/carrito` (previsualización Split-Order por CP).
- **Checkout y Órdenes:** `/checkout` (tarjeta tokenizada PCI SAQ-A, SPEI, OXXO), `/checkout/success` (informativa únicamente, `R-PAY-01`), `/orden/[id]` (seguimiento en tiempo real por sub-orden).
- **Portal de Taller:** `/reparaciones` (citas y búsqueda por código `REP-8841`), `/reparaciones/[ticketId]` (evidencia fotográfica `R-REP-01`, cotización separada `PART_LOCAL`/`PART_DROPSHIP`/`LABOR` y aprobación por OTP `482910`).
- **Panel Admin (protegido por `src/proxy.ts` + `requireStaffWithMFA` aal2):** `/admin/ordenes`, `/admin/taller`, `/admin/proveedores`.

## Cómo probar el Hito de Integración 4 (`< 500ms` sin recargar)

1. Abre `http://localhost:3000/` en el **Navegador A** (y `/reparaciones/tkt_rep_8841` con sesión **Cliente A**).
2. Abre `http://localhost:3000/admin/proveedores` en el **Navegador B** (con sesión **Admin MFA aal2** desde la barra superior).
3. Ajusta el stock local en el Navegador B (o avanza el ticket `REP-8841` en `/admin/taller`) y observa la actualización instantánea vía SSE (`public:catalog` y `repair:tkt_rep_8841`) en el Navegador A sin recargar la página ni exponer PII.

## Integración futura con el monorepo (`packages/*`)

- `src/lib/contracts/*` replica `@repo/contracts`.
- `src/lib/domain/*` replica `@repo/domain`.
- `src/lib/bff-client.ts` centraliza las llamadas a backend: al conectar Fases 1–3, solo se reemplaza la delegación de `./sandbox/store` y `./sandbox/security` por los paquetes reales `@repo/db`, `@repo/dropshipping`, `@repo/payments`, `@repo/security` y `@repo/repair-rma`.
