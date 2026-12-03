# Paper Maestro de Arquitectura e Ingeniería: "PC Tienda y Reparación"
## Plataforma Híbrida de Dropshipping Tecnológico, Inventario Local, Armado de PCs y Taller de Reparaciones

> [!IMPORTANT]
> **Propósito de este documento:** Este documento es el contrato técnico-operativo maestro para construir **PC Tienda y Reparación** desde cero hasta producción sin deuda arquitectónica fatal. Define las **leyes inquebrantables** del sistema, la **división exacta de código por equipo**, las **firmas de funciones obligatorias** y el **protocolo de ensamblaje final** para que todos los módulos encajen sin fricciones, condiciones de carrera ni fugas de dinero o seguridad.

---

## Índice General

1. [Visión Arquitectónica del Negocio Híbrido y Stack Canónico](#1-visión-arquitectónica-del-negocio-híbrido-y-stack-canónico)
2. [Las 46 Leyes Inquebrantables del Sistema](#2-las-46-leyes-inquebrantables-del-sistema)
3. [Modelado Maestro: Entidad-Relación, Máquinas de Estado y Secuencia End-to-End](#3-modelado-maestro-entidad-relación-máquinas-de-estado-y-secuencia-end-to-end)
4. [Entregables Exactos por Equipo: Tipo de Código, Estructura y Funciones Obligatorias](#4-entregables-exactos-por-equipo-tipo-de-código-estructura-y-funciones-obligatorias)
5. [Módulos Complementarios Críticos (6 al 9)](#5-módulos-complementarios-críticos-6-al-9)
6. [Protocolo de Integración Final y Criterios de Aceptación (Definition of Done)](#6-protocolo-de-integración-final-y-criterios-de-aceptación-definition-of-done)

---

## 1. Visión Arquitectónica del Negocio Híbrido y Stack Canónico

### 1.1 Por qué un negocio de PC y reparación NO es un dropshipping genérico
Un dropshipping tradicional de productos genéricos (ropa, gadgets simples) solo conecta un carrito a un proveedor externo. **PC Tienda y Reparación** opera bajo un **modelo híbrido de triple flujo** con riesgos financieros y técnicos mucho más altos:

1. **Flujo A — Dropshipping de Hardware Tecnológico (Alto Ticket):** Venta de CPUs, GPUs, tarjetas madre, RAM, fuentes de poder, monitores y laptops directamente desde mayoristas tecnológicos (APIs B2B, feeds XML/JSON/EDI, SFTP/CSV). Requiere validación de **compatibilidad técnica**, control estricto de **volatilidad de precios y stock en minutos**, protección extrema contra **contracargos/carding** y manejo de **RMA por número de serie**.
2. **Flujo B — Inventario Local Propio y Armado a Medida (PC Builder):** Productos almacenados físicamente en la tienda local (gabinetes, pasta térmica, SSDs de alta rotación, cables, equipos reacondicionados) combinados en el mismo carrito con piezas de dropshipping y un servicio de **ensamblaje/testing**.
3. **Flujo C — Taller de Reparaciones y Diagnóstico Local:** Recepción física de equipos de clientes, inspección con evidencia fotográfica, tablero de estado en tiempo real para el cliente, cotización de refacciones (que pueden venir del stock local o pedirse por dropshipping al proveedor), aprobación digital del cliente y entrega con garantía documentada.

Esta realidad exige una **arquitectura orientada a eventos y contratos estrictos**, donde una orden del cliente (**Orden Padre**) puede dividirse internamente en múltiples **Sub-órdenes de Despacho (`fulfillment_orders`)**: unas van al mostrador/bodega local, otras al Proveedor A, otras al Proveedor B y otras a la cola del taller técnico.

### 1.2 Mapa Macro de Arquitectura

```mermaid
flowchart TD
    Cliente["Cliente Web y Móvil (Next.js App Router)"] --> WAF["Edge / WAF / Rate Limiter / Bot Guard"]
    Admin["Personal Tienda y Técnicos (Portal Interno)"] --> WAF
    WAF --> WebBFF["Capa Web y BFF (Node.js 24 LTS + Proxy Auth)"]

    WebBFF --> Sec["Módulo 5: Seguridad, RBAC y Antifraude"]
    WebBFF --> DB["Módulo 3: Postgres + RLS + Reservas Atómicas"]
    WebBFF --> Pay["Módulo 4: Orquestador de Pagos y Ledger"]

    DB -- "Trigger Transaccional" --> Outbox["Tabla Outbox (Eventos Durables)"]
    DB -- "Canal Privado Autorizado" --> RT["Motor Realtime (WebSockets / SSE)"]
    RT --> Cliente
    RT --> Admin

    Outbox --> Queue["Módulo 6: Bus de Colas Durables y DLQ"]
    Queue --> DropWorker["Módulo 2: Workers de Dropshipping y Routing"]
    Queue --> RepWorker["Módulo 7: Motor de Taller, Armado y RMA"]
    Queue --> NotifWorker["Módulo 8 y 9: Notificaciones, Facturación y Auditoría"]

    DropWorker --> SupA["Proveedor Mayorista A (REST/GraphQL API)"]
    DropWorker --> SupB["Proveedor Mayorista B (SFTP/XML/EDI)"]
    PayWebhooks["Webhooks de Pasarela (Stripe / MercadoPago)"] --> Sec
    Sec --> Pay
    Pay --> DB
```

### 1.3 Stack Tecnológico Canónico Propuesto
Para que todos los equipos hablen el mismo idioma y compartan tipos en tiempo de compilación (eliminando errores de integración en runtime), se fija el siguiente stack unificado:

| Capa | Tecnología Recomendada | Justificación Arquitectónica |
| :--- | :--- | :--- |
| **Lenguaje y Monorepo** | **TypeScript 5.x (Strict Mode) + pnpm Workspaces + Turborepo** | Contratos compartidos entre frontend, workers, webhooks y DB; validación en build si alguien rompe una firma. |
| **Frontend + BFF** | **Next.js (App Router) sobre Node.js 24 LTS** | SSR/ISR para SEO del catálogo de hardware, hidratación reactiva para stock y precios, `proxy.ts` para sesión y cabeceras de seguridad, Server Actions/Route Handlers sobre runtime completo de Node.js. |
| **Validación de Fronteras** | **Zod** | Esquema único que genera tipos TypeScript y valida payloads HTTP, webhooks y feeds de proveedores en runtime. |
| **Base de Datos y Realtime** | **PostgreSQL 16+ (ej. Supabase Postgres + Realtime + RLS)** | Transacciones ACID para reservas de inventario y libro contable de doble partida; Row-Level Security nativa; canales Realtime autenticados para tablero de reparaciones y cambios de stock. |
| **Caché y Rate Limiting** | **Redis (ej. Upstash Redis)** | Rate limiting por ventana deslizante, locks distribuidos de ingesta y caché de catálogo de lectura rápida (nunca fuente de verdad para cobros). |
| **Colas y Workflows Durables** | **Motor de Colas Durables (ej. Vercel Queues / Workflows o BullMQ sobre Redis persistente)** | Reintentos con backoff exponencial, Dead Letter Queues (DLQ), ejecución garantizada de órdenes hacia proveedores lentos. |
| **Pagos** | **Stripe + Pasarela Local (ej. MercadoPago / OpenPay / SPEI según país)** | Adaptador único detrás de interfaz común; 3D Secure 2 obligatorio en alto ticket; nunca almacenar PAN/CVV. |
| **Observabilidad** | **OpenTelemetry + Logs JSON estructurados (Sentry / Axiom / Datadog)** | Trazabilidad distribuida con `correlation_id` desde el clic de pago hasta el tracking del mayorista. |

### 1.4 Estructura Exacta del Monorepo y Propiedad de Equipos (Code Ownership)

Ningún equipo puede editar fuera de su directorio asignado sin Pull Request aprobado por el equipo dueño y el Arquitecto de Integración:

```text
pc-tienda-y-reparacion/
├── apps/
│   ├── web/                    # [EQUIPO 1] Storefront, PC Builder, Portal Cliente, Admin UI, BFF Routes
│   ├── api-webhooks/           # [EQUIPO 4] Receptores aislados de webhooks de pagos y proveedores
│   └── workers/                # [EQUIPO 2 & 6] Consumidores de colas (sync catálogo, orden a proveedor, tracking, cron)
├── packages/
│   ├── contracts/              # [EQUIPO 0 / TODOS] Tipos puros, esquemas Zod, enums de estado, errores de dominio
│   ├── domain/                 # [EQUIPO 0] Lógica pura sin I/O: dinero en centavos, márgenes, compatibilidad PC
│   ├── db/                     # [EQUIPO 3] Migraciones SQL, RLS, RPCs PL/pgSQL, cliente tipado y suscripciones Realtime
│   ├── dropshipping/           # [EQUIPO 2] Adaptadores de proveedores, normalizador MPN, smart router, circuito breaker
│   ├── payments/               # [EQUIPO 4] Adaptadores Stripe/Local, máquina de pagos, ledger de doble partida
│   ├── security/               # [EQUIPO 5] Auth/RBAC guards, antifraude, rate limit, cifrado KMS/AES, audit logger
│   ├── queue/                  # [EQUIPO 6] Cliente outbox, publisher, wrapper de idempotencia y DLQ
│   ├── repair-rma/             # [EQUIPO 7] Flujo de taller local, cotizaciones, números de serie y RMA
│   ├── observability/          # [EQUIPO 8] Logger estructurado, métricas, trazas OTel y conciliación
│   └── tax-billing/            # [EQUIPO 9] Impuestos por jurisdicción y generador de facturación fiscal
├── package.json
├── pnpm-workspace.yaml
└── turbo.json
```

---

## 2. Las 46 Leyes Inquebrantables del Sistema

Cualquier código que viole cualquiera de estas reglas **se rechaza automáticamente en Code Review o CI**. No existen "excepciones temporales para lanzar rápido".

### 2.1 Leyes de Arquitectura y Contratos (`R-ARCH`)

| ID | Regla Inquebrantable | Desastre que Previene | Mecanismo de Cumplimiento |
| :--- | :--- | :--- | :--- |
| **R-ARCH-01** | **Prohibido dinero en punto flotante (`float`/`number` decimal).** Todo monto monetario se almacena, transporta y calcula como **entero en la unidad mínima** (`amount_cents: number` entero o `bigint` en SQL) acompañado siempre de su `currency` ISO-4217 (`MXN`, `USD`, etc.). | Errores de redondeo (`0.1 + 0.2 !== 0.3`) que rompen la conciliación contable y hacen fallar capturas en Stripe/pasarelas por 1 centavo. | Tipo branded `MoneyCents` en `packages/contracts` + columnas `BIGINT` en Postgres + `CHECK (amount_cents >= 0)` donde corresponda. |
| **R-ARCH-02** | **Contratos Zod como única frontera entre módulos.** Ningún módulo importa tipos internos privados o esquemas de tabla crudos de otro módulo; solo DTOs exportados desde `packages/contracts`. | Acoplamiento espagueti donde un cambio en la tabla del proveedor rompe la UI del carrito. | Reglas ESLint (`no-restricted-imports`) bloqueando imports cruzados entre paquetes fuera de `index.ts` y `contracts`. |
| **R-ARCH-03** | **El Frontend jamás es fuente de autoridad de negocio.** Precios, descuentos, costo de envío, impuestos, compatibilidad de PC y permisos enviados desde el navegador se ignoran y se recalculan en el servidor antes de crear cualquier intención de pago. | Atacantes modificando el JSON del carrito en DevTools para comprar una GPU de `$15,000` en `$1`. | Funciones puras en `packages/domain` ejecutadas exclusivamente en BFF/RPC; el cliente solo envía `{ sku_id, quantity, coupon_code }`. |
| **R-ARCH-04** | **Separación estricta entre Orden Padre y Sub-órdenes de Despacho.** Toda compra genera 1 `order` (financiera, cara al cliente) y N `fulfillment_orders` (operativas: local, proveedor A, proveedor B, taller). | Que un retraso o cancelación parcial de un proveedor bloquee el envío de piezas que sí están en tienda o impida emitir un reembolso parcial limpio. | Restricción de esquema en `packages/db`: ningún flujo de envío o tracking apunta a `orders`; todos apuntan a `fulfillment_orders`. |
| **R-ARCH-05** | **Ninguna llamada HTTP externa dentro de una transacción SQL abierta.** Jamás se llama a Stripe, MercadoPago o a la API de un mayorista mientras Postgres sostiene un `BEGIN ... COMMIT` con bloqueos de fila. | Agotamiento total del pool de conexiones (`connection pool exhaustion`) y deadlocks si el proveedor tarda 15 segundos en responder. | Patrón Outbox: la transacción SQL persiste el estado y un evento en `outbox_events` en `< 20ms`; el worker ejecuta la llamada HTTP fuera de la transacción. |
| **R-ARCH-06** | **Propagación obligatoria de `correlation_id` e `idempotency_key`.** Toda petición de mutación crea o propaga un `correlation_id` UUIDv7 que viaja por logs, colas, pagos y órdenes a proveedores. | Imposibilidad de rastrear qué pasó cuando un cliente pagó pero su orden no llegó al proveedor. | Contexto de ejecución obligatorio en `packages/observability` exigido como parámetro en adaptadores y workers. |

### 2.2 Leyes de Dropshipping, Catálogo y Márgenes (`R-DROP`)

| ID | Regla Inquebrantable | Desastre que Previene | Mecanismo de Cumplimiento |
| :--- | :--- | :--- | :--- |
| **R-DROP-01** | **Desacoplamiento total entre Catálogo Maestro y Ofertas de Proveedores.** El SKU interno (`master_products`) se vincula por identificadores industriales (`MPN` — Manufacturer Part Number, `EAN`/`UPC`), nunca por el título del proveedor ni usando su ID como clave primaria. | Duplicación de productos en la tienda cuando 2 mayoristas venden la misma GPU, o pérdida de historial/SEO si cambias de proveedor. | Tabla separada `supplier_offers` con llave única `(supplier_id, supplier_sku)` apuntando a `master_product_id`. |
| **R-DROP-02** | **Prohibido vender con margen neto negativo o por debajo del piso de seguridad.** El precio al público debe cubrir: `costo_proveedor + envío_real_estimado + comisión_pasarela + impuesto_aplicable + reserva_RMA_%(1-3%) + margen_mínimo_categoría`. | Perder dinero en cada venta de componentes pesados (gabinetes, fuentes, monitores) donde el envío del mayorista se come la ganancia. | Función pura `calculateSafeRetailPrice()` en `packages/domain` + regla SQL que marca `is_sellable = false` si `retail_price < floor_price`. |
| **R-DROP-03** | **Stock virtual con colchón de seguridad (Safety Buffer).** Si un mayorista reporta `stock <= buffer_minimo` (por defecto 2 unidades para alta rotación o 3 para GPUs), la tienda publica `stock_disponible = 0` (no vendible por dropshipping). | Vender la última pieza del mayorista que otro comprador de otra tienda ya tomó 30 segundos antes (overselling inter-canal). | Regla aplicada obligatoriamente en `normalizeSupplierOffer()` dentro de `packages/dropshipping`. |
| **R-DROP-04** | **Validación en vivo de precio y stock antes de capturar el pago (Pre-Auth Check).** Si el último sync del proveedor tiene más de `T` minutos (ej. 10 min) o es ticket alto (`> $300 USD`), se consulta la API del proveedor en vivo antes de autorizar el cobro. Si el costo subió sobre el margen mínimo, se bloquea el checkout y se actualiza el carrito en tiempo real. | Cobrarle al cliente `$400` por un CPU que el proveedor acaba de subir a `$460`. | `verifyLiveSupplierAvailability()` invocado en el paso `prepareCheckoutSession()`. |
| **R-DROP-05** | **Motor de Compatibilidad obligatorio en Armado de PCs.** Un carrito marcado como `pc_build` o que usa el configurador no puede pasar a pago con errores críticos de compatibilidad (Socket CPU/Motherboard, generación DDR4/DDR5, longitud GPU vs gabinete, factor de forma ATX/ITX, TDP vs Watts reales de PSU). | Devoluciones masivas de clientes furiosos porque compraron RAM DDR5 para una placa DDR4, pagando la tienda el envío de ida y vuelta. | `validatePcBuildCompatibility()` ejecutado tanto en UI (feedback instantáneo) como en el servidor al crear la orden. |
| **R-DROP-06** | **Enrutamiento determinista y ponderado (Smart Routing).** La selección de fuente de despacho sigue prioridad estricta configurable: 1) Inventario local propio (si margen y entrega ganan), 2) Proveedor con menor `landed_cost` (costo + envío + riesgo RMA) y SLA probado, 3) Proveedor secundario de respaldo. | Enviar una orden a un proveedor más caro o con 40% de retrasos solo porque apareció primero en el query. | Algoritmo puro `selectOptimalFulfillmentSource()` con registro de decisión auditado (`routing_decision_snapshot`). |
| **R-DROP-07** | **Congelamiento de Snapshot de Proveedor al momento de la compra.** Al confirmar una orden, se guarda una copia inmutable del costo unitario pactado, SKU del proveedor, dirección de entrega y política de envío en `fulfillment_order_items`. | Que una actualización del feed del proveedor al día siguiente altere los costos históricos y arruine el cálculo de utilidades y reembolsos. | Columnas snapshot inmutables sin foreign key mutable hacia `supplier_offers.cost_cents`. |
| **R-DROP-08** | **Circuit Breaker automático por proveedor.** Si un proveedor supera un umbral de errores HTTP 5xx, timeouts o rechazos por falta de stock (ej. > 15% en 30 minutos), su circuito se abre automáticamente y todas sus ofertas pasan temporalmente a `unavailable` o hacen failover al proveedor B. | Seguir aceptando dinero de clientes para un proveedor cuya API está caída o desfasada. | Estado de salud en Redis + Postgres (`supplier_health`) verificado por `DropshipCircuitBreaker`. |

### 2.3 Leyes de Base de Datos Reactiva en Tiempo Real e Inventario (`R-DB`)

| ID | Regla Inquebrantable | Desastre que Previene | Mecanismo de Cumplimiento |
| :--- | :--- | :--- | :--- |
| **R-DB-01** | **Reserva atómica con TTL antes del cobro.** Nadie inicia una pasarela de pago sin antes adquirir una `inventory_reservation` atómica en Postgres (usando `UPDATE ... WHERE available >= qty` o `SELECT ... FOR UPDATE`) con expiración estricta (ej. 15 minutos). | Dos usuarios comprando el último monitor local al mismo milisegundo y cobrándole a ambos. | RPC `reserve_inventory_atomic()` en PL/pgSQL; job programado libera reservas expiradas. |
| **R-DB-02** | **Restricciones físicas de integridad en Postgres (`CHECK`, `UNIQUE`, `FK`).** La integridad de saldos no negativos (`stock_on_hand >= 0`, `stock_reserved >= 0`, `stock_reserved <= stock_on_hand`) vive en la base de datos, jamás solo en `if` de JavaScript. | Bugs de concurrencia o scripts defectuosos dejando inventarios en `-3`. | `ALTER TABLE local_inventory ADD CONSTRAINT ...` verificado en migraciones CI. |
| **R-DB-03** | **Realtime es un canal de lectura y señalización, NUNCA de mutación confiable.** Los clientes reciben actualizaciones en vivo vía WebSockets/Supabase Realtime (stock cambiado, precio actualizado, reparación pasó de "Diagnóstico" a "Listo"), pero toda acción de escritura pasa por endpoints/RPCs autenticados. | Usuarios manipulando mensajes de WebSocket o perdiendo consistencia si se desconecta su Wi-Fi 5 segundos. | Políticas Realtime solo-suscripción + revalidación de estado contra API al reconectar (`resyncOnReconnect`). |
| **R-DB-04** | **Canales Realtime segregados por autorización (Zero PII Broadcast).** El canal público solo emite `{ product_id, availability_status, display_price_cents }`. El progreso de reparaciones, órdenes y pagos viaja en canales privados por `user_id` o `order_id` protegidos por JWT y RLS de Realtime. | Fuga masiva de nombres, direcciones, teléfonos y montos de compra de clientes a cualquier visitante conectado al socket público. | Configuración RLS sobre `realtime.messages` + pruebas automatizadas de suscripción cruzada entre Usuario A y Usuario B. |
| **R-DB-05** | **Anti-Thundering Herd y Debounce en eventos masivos.** Cuando una ingesta de proveedor actualiza 25,000 SKUs, está **estrictamente prohibido** disparar 25,000 eventos Realtime individuales al navegador. Solo se emiten notificaciones Realtime para cambios de disponibilidad/precio en productos con `watchers` activos o dentro del catálogo visible/carritos activos, agrupados en lotes. | Saturación de CPU de la base de datos y caída masiva de navegadores de clientes durante la sincronización nocturna del catálogo. | Tabla de diff en ingesta (`catalog_sync_diffs`) + coalescencia de eventos en `packages/queue`. |
| **R-DB-06** | **Queries acotados, índices obligatorios y connection pooling.** Toda tabla consultada desde storefront o portal usa paginación por cursor (`keyset pagination`), límites máximos (`LIMIT <= 100`) e índices compuestos sobre claves de filtro y `RLS` (`user_id`, `status`, `created_at`). | Secuestro de CPU de Postgres por un `SELECT *` o un `OFFSET 50000` bajo carga. | Linter SQL + pruebas `EXPLAIN ANALYZE` en CI sobre datos semilla sintéticos. |
| **R-DB-07** | **Prohibido `DELETE` físico en entidades financieras y operativas.** Órdenes, pagos, reservas usadas, logs, tickets de reparación, ofertas cerradas y seriales usan soft-delete o estados terminales (`cancelled`, `archived`, `voided`). | Pérdida de trazabilidad fiscal, contable y de garantías ante auditorías o disputas meses después. | Triggers de bloqueo de `DELETE` o revocación de permiso `DELETE` para roles de aplicación. |

### 2.4 Leyes de Pasarela de Pagos y Libro Contable (`R-PAY`)

| ID | Regla Inquebrantable | Desastre que Previene | Mecanismo de Cumplimiento |
| :--- | :--- | :--- | :--- |
| **R-PAY-01** | **Webhooks verificados son la ÚNICA verdad de pago confirmado.** La página `/checkout/success` a la que vuelve el usuario es meramente informativa; jamás marca una orden como `paid` ni dispara la orden al proveedor. Solo un webhook con firma criptográfica válida (o polling autenticado servidor-a-servidor) transiciona el estado a `paid`. | Atacantes navegando directamente a `/checkout/success?order=123` y obteniendo gratis una PC de `$2,000 USD`. | Transición `pending_payment -> paid` permitida únicamente desde `packages/payments` tras `verifyWebhookSignature()`. |
| **R-PAY-02** | **Idempotencia estricta en entrada y salida.** Todo `PaymentIntent` creado usa un `idempotency_key` determinista derivado de `(order_id, attempt_number)`; todo webhook entrante registra su `provider_event_id` en tabla con índice `UNIQUE` antes de procesarse. | Dobles cobros por doble clic o envío duplicado de la orden al proveedor porque Stripe reintentó el webhook 3 veces. | Tabla `payment_webhook_events (provider, provider_event_id UNIQUE)` dentro de la misma transacción que actualiza el pago. |
| **R-PAY-03** | **Máquina de estados monotónica y validada.** Las transiciones de pago solo avanzan por aristas válidas (`created -> requires_action -> authorized -> captured -> partially_refunded / refunded / disputed`). Un webhook tardío `payment_intent.created` nunca sobrescribe un estado `captured`. | Que un evento fuera de orden revierta una orden pagada a pendiente y cancele la entrega o vuelva a cobrar. | Función `assertValidPaymentTransition(current, next)` + locking optimista/pesimista en SQL. |
| **R-PAY-04** | **Libro Contable Inmutable de Doble Partida (Double-Entry Ledger).** Toda entrada de dinero, comisión estimada de pasarela, pago a proveedor, costo de envío, impuesto y reembolso registra asientos `DEBIT`/`CREDIT` que suman cero por transacción. | No saber al final del mes cuánto dinero es realmente ganancia vs dinero debido a proveedores vs IVA retenido vs fondos congelados por disputas. | Tabla `ledger_entries` append-only (sin `UPDATE`/`DELETE`) + RPC `record_balanced_ledger_tx()`. |
| **R-PAY-05** | **Autorización y Captura Inteligente en Alto Ticket (Auth & Hold).** En compras de dropshipping de alto valor o riesgo medio, se pre-autoriza la tarjeta (`capture_method: manual`), se confirma disponibilidad con el proveedor y se ejecuta el `capture` inmediatamente al confirmar que la sub-orden fue aceptada por el mayorista (dentro de la ventana de autorización). | Cobrar comisiones irreversibles de pasarela cuando el proveedor rechaza el pedido por falta de stock 20 segundos después. | Flujo configurable `AUTH_THEN_CAPTURE` en `PaymentOrchestrator`. |
| **R-PAY-06** | **Reembolsos granulares a nivel de Sub-orden.** Si el Proveedor B cancela 1 componente de una orden de 3 ítems, el sistema calcula automáticamente el reembolso proporcional exacto (precio + impuesto proporcional + ajuste de envío si aplica) y lo ejecuta contra el `charge_id` original sin cancelar el resto de la orden. | Reembolsar de más (pérdida directa) o cancelar toda la orden incluyendo los componentes que ya van en camino. | `issuePartialFulfillmentRefund(fulfillmentOrderId)` ligado al `ledger` y al `payment_intent`. |
| **R-PAY-07** | **Conciliación diaria obligatoria (Triple Match).** Cada 24 horas se cruza automáticamente: `(1) Órdenes Pagadas en DB` vs `(2) Liquidaciones/Settlements de Pasarela` vs `(3) Facturas/Cargos de Proveedores`. Cualquier diferencia > `0` centavos dispara una alerta P1. | Fugas silenciosas de dinero por webhooks perdidos, comisiones inesperadas o cargos huérfanos en el mayorista. | Job `reconcileDailyFinancials()` en Módulo 8. |

### 2.5 Leyes de Seguridad, Privacidad y Antifraude (`R-SEC`)

| ID | Regla Inquebrantable | Desastre que Previene | Mecanismo de Cumplimiento |
| :--- | :--- | :--- | :--- |
| **R-SEC-01** | **Cero datos de tarjeta en nuestros servidores (PCI-DSS SAQ-A).** Los formularios de tarjeta usan exclusivamente Elements/SDKs tokenizados hospedados por la pasarela (Stripe Elements / MercadoPago Bricks). Ningún input de tarjeta toca nuestro DOM directo, logs, Redis ni Postgres. | Responsabilidad legal y multas millonarias por violación PCI-DSS si un atacante compromete el servidor web. | CSP estricto (`script-src`, `frame-src` restringidos a pasarelas autorizadas) + zero card fields en schemas Zod. |
| **R-SEC-02** | **Row-Level Security (RLS) por defecto en todas las tablas expuestas y cero confianza en `user_metadata`.** Toda tabla en esquema accesible por API tiene `ENABLE ROW LEVEL SECURITY`. Los roles administrativos (`admin`, `technician`, `warehouse`) se leen exclusivamente de `app_metadata` (no editable por el usuario) o tabla de roles en servidor, nunca de `user_metadata`. Vistas SQL usan `WITH (security_invoker = true)` y funciones privilegio mínimo (`SECURITY INVOKER`). | Escalada de privilegios donde cualquier usuario modifica su perfil JSON añadiendo `role: "admin"` y lee toda la base de datos o altera precios. | Políticas RLS con `TO authenticated` + predicado de propiedad (`(SELECT auth.uid()) = user_id`) + `WITH CHECK` en updates + auditoría automática con advisors de seguridad en CI. |
| **R-SEC-03** | **Aislamiento total de llaves privilegiadas (`service_role`, API Keys de proveedores, secretos de webhook).** Ninguna llave privada tiene prefijo `NEXT_PUBLIC_` ni llega al bundle de cliente. Las credenciales de proveedores se guardan cifradas con AES-256-GCM / KMS y solo se descifran en memoria dentro de `workers` o backend autorizado. | Robo completo de la base de datos o vaciado del crédito en cuenta mayorista por inspección del código JavaScript en el navegador. | Scanner de secretos en CI (`gitleaks`) + validación en build que prohíbe variables secretas en `apps/web/src/components/**`. |
| **R-SEC-04** | **Verificación criptográfica obligatoria y tolerancia de timestamp en Webhooks.** Cada webhook valida firma HMAC/RSA usando comparación en tiempo constante (`timingSafeEqual`) y rechaza timestamps mayores a 5 minutos (anti-replay). | Ataques de replay o inyección de falsos eventos de pago pagado. | `verifyHmacWebhook()` en `packages/security` aplicado antes de parsear cualquier body JSON. |
| **R-SEC-05** | **Motor Antifraude Pre-Despacho obligatorio en hardware PC.** Toda orden se puntúa (`fraud_risk_score`) antes de enviarse al proveedor: discrepancia país IP vs tarjeta, múltiples tarjetas fallidas, dirección de envío distinta a facturación en pedidos > `$500 USD`, velocidad de compras por IP/dispositivo/correo, emails desechables. Órdenes con score alto quedan en `manual_review` **antes** de hacer el pedido irreversible al mayorista. | Carders comprando 5 RTX 4090 con tarjetas robadas que el mayorista sí te cobra a ti de forma irreversible, y luego el banco te hace contracargo a los 30 días. | `evaluateOrderFraudRisk()` en `packages/security` bloqueando el paso a `dispatch_to_supplier` cuando `risk_level === 'HIGH'`. |
| **R-SEC-06** | **Autenticación robusta con MFA obligatorio para roles internos.** Clientes pueden usar Email+Password/Passkey/OAuth; empleados (`admin`, `technician`, `ops`) tienen MFA obligatorio, expiración corta de sesión y bloqueo tras intentos fallidos. | Toma de control del panel interno para cambiar cuentas bancarias de retiro o desviar envíos de reparaciones. | Política de sesión en `proxy.ts` y verificación `requireStaffWithMFA()` en endpoints `/api/admin/**` y `/api/workshop/**`. |
| **R-SEC-07** | **Protección contra SSRF, XSS, CSRF e Inyección SQL.** Prohibido concatenar strings en SQL; prohibido renderizar HTML sin sanitizar en descripciones de proveedores (los feeds XML/HTML de mayoristas suelen traer scripts o estilos rotos); prohibido hacer `fetch()` a URLs dinámicas no validadas en allowlists al descargar imágenes de proveedores. | Que un feed comprometido de un proveedor inyecte XSS en tu tienda o ejecute SSRF contra metadatos internos de la nube (`169.254.169.254`). | `sanitizeSupplierHtml()` + `safeFetchExternalAsset()` con allowlist de dominios/IPs privadas bloqueadas + consultas parametrizadas estrictas. |
| **R-SEC-08** | **Bitácora Forense Inmutable (`audit_logs`).** Todo cambio de precio manual, reembolso, cambio de estado de orden/reparación, acceso a PII de cliente o modificación de rol escribe un registro con `actor_id`, `ip_hash`, `before`, `after` y `timestamp`. | Incapacidad de investigar robos internos, errores operativos o incidentes de seguridad. | Trigger / wrapper `writeAuditLog()` con permisos `INSERT`-only para el rol de app. |

### 2.6 Leyes del Taller de Reparaciones, Armado y RMA (`R-REP`)

| ID | Regla Inquebrantable | Desastre que Previene | Mecanismo de Cumplimiento |
| :--- | :--- | :--- | :--- |
| **R-REP-01** | **Evidencia de ingreso y números de serie obligatorios.** Ningún equipo entra a taller sin registro fotográfico firmado por timestamp/hash y captura de números de serie de componentes clave (si son accesibles) en `repair_intake_media`. | Demandas o reclamos falsos ("mi laptop entró sin ese rayón en la pantalla" o "me cambiaron mi SSD por uno más lento"). | Restricción de transición: `draft -> checked_in` falla si `intake_photos.length < 2` y checklist está incompleto. |
| **R-REP-02** | **Aprobación explícita y trazable del cliente antes de reparar o cambiar presupuesto.** Si el diagnóstico encuentra daño adicional o requiere pedir pieza por dropshipping, la orden pasa a `awaiting_customer_approval` con un enlace firmado/OTP. Sin aprobación guardada, el técnico **no** puede marcar `repair_in_progress`. | Reparar un equipo caro y que el cliente se niegue a pagar alegando que nunca autorizó el monto. | Guard `assertQuoteApproved(ticketId, quoteVersion)` en el backend del taller. |
| **R-REP-03** | **Trazabilidad de Números de Serie en ventas y entregas.** Toda GPU, CPU, motherboard, laptop y refacción mayor despachada (local o por proveedor si lo reporta) o instalada en armado/taller registra su `serial_number` vinculado al `fulfillment_order_item` o `repair_ticket_id`. | Fraude de intercambio de piezas ("compro una GPU nueva y devuelvo mi GPU quemada idéntica dentro de la caja"). | Tabla `item_serial_numbers` consultada obligatoriamente al abrir cualquier solicitud de RMA. |
| **R-REP-04** | **Separación contable y fiscal entre Pieza y Mano de Obra.** En servicios de reparación o PC armada, las refacciones y el servicio técnico tienen líneas distintas, garantías distintas (garantía de fabricante/proveedor vs garantía de servicio local) e impuestos diferenciados si la ley local lo exige. | Problemas fiscales y confusión legal sobre si una garantía cubre el hardware o la instalación. | Esquema `repair_quote_lines` con `line_type: 'PART_LOCAL' | 'PART_DROPSHIP' | 'LABOR'`. |
| **R-REP-05** | **Reserva de refacción dropshipping ligada al ticket de reparación.** Cuando una reparación requiere una refacción de dropshipping, se crea una `fulfillment_order` con destino `"TIENDA_LOCAL"` vinculada al `repair_ticket_id`, y el tablero del cliente muestra automáticamente `"Esperando refacción en tránsito"`. | Perder rastro de qué pieza comprada al mayorista pertenecía a qué cliente del taller. | Columna `linked_repair_ticket_id` nullable con FK en `fulfillment_orders`. |

### 2.7 Leyes de Resiliencia, Colas y Operaciones (`R-OPS`)

| ID | Regla Inquebrantable | Desastre que Previene | Mecanismo de Cumplimiento |
| :--- | :--- | :--- | :--- |
| **R-OPS-01** | **Entrega Al-Menos-Una-Vez (At-Least-Once) con Consumidores Idempotentes.** Toda cola de trabajos usa el patrón Outbox y cada consumidor tolera recibir el mismo mensaje 2 o más veces sin duplicar pedidos al proveedor ni emails al cliente. | Enviar dos veces la misma orden de compra al mayorista porque un worker se reinició justo antes de hacer ACK. | Llave idempotente en `supplier_purchase_attempts` verificada antes del `POST` al mayorista. |
| **R-OPS-02** | **Backoff Exponencial con Jitter + Dead Letter Queue (DLQ) con alerta.** Todo fallo transitorio (timeout, 429, 502) reintenta con espera exponencial + aleatoriedad; tras `N` reintentos (ej. 5), el mensaje pasa a DLQ y dispara alerta inmediata al equipo operativo. | Perder silenciosamente órdenes pagadas o saturar a un proveedor caído con miles de reintentos por segundo. | Wrapper uniforme `executeWithRetryAndDLQ()` en `packages/queue`. |
| **R-OPS-03** | **Kill-Switch Operativo Instantáneo.** Desde la configuración global / panel admin se debe poder apagar en `< 5 segundos`: (a) un proveedor entero, (b) el checkout de dropshipping manteniendo solo reparaciones, o (c) una categoría específica. | Seguir perdiendo dinero ante un bug en el feed de precios de un mayorista o caída de logística nacional. | Flags en `system_runtime_flags` cacheados con TTL máximo de 5s en Redis/Global Config. |
| **R-OPS-04** | **Pruebas negativas obligatorias antes de Merge.** Todo PR que toque RLS, pagos, reservas o routing debe incluir pruebas que intenten *romper* la regla (ej. doble reserva concurrente, webhook falso, usuario A leyendo ticket de usuario B). | Desplegar código que funciona en el "happy path" pero quiebra la seguridad o el dinero bajo concurrencia real. | Gate obligatorio en CI (`pnpm test:security && pnpm test:concurrency && pnpm test:contracts`). |
| **R-OPS-05** | **Backups verificados y Migraciones Forward-Only seguras.** Ninguna migración destructiva (`DROP COLUMN`, `ALTER TYPE` bloqueante) se ejecuta sin fase previa de compatibilidad (Expand-Contract). | Caída de producción durante un despliegue porque los workers antiguos siguen leyendo columnas borradas. | Linter de migraciones + pruebas de rollback/restore semanales. |

---

## 3. Modelado Maestro: Entidad-Relación, Máquinas de Estado y Secuencia End-to-End

### 3.1 Modelo Entidad-Relación Canónico (`erDiagram`)

```mermaid
erDiagram
    USERS ||--o{ ORDERS : places
    USERS ||--o{ REPAIR_TICKETS : owns
    USERS ||--o{ CARTS : owns

    MASTER_PRODUCTS ||--o{ SUPPLIER_OFFERS : has
    SUPPLIERS ||--o{ SUPPLIER_OFFERS : provides
    MASTER_PRODUCTS ||--o| LOCAL_INVENTORY : stocked_in
    MASTER_PRODUCTS ||--o| PC_COMPONENT_SPECS : has_specs

    CARTS ||--o{ CART_ITEMS : contains
    MASTER_PRODUCTS ||--o{ CART_ITEMS : referenced_by

    ORDERS ||--o{ INVENTORY_RESERVATIONS : holds
    ORDERS ||--o{ FULFILLMENT_ORDERS : splits_into
    ORDERS ||--o{ PAYMENTS : paid_via
    ORDERS ||--o{ LEDGER_TRANSACTIONS : generates

    FULFILLMENT_ORDERS ||--o{ FULFILLMENT_ITEMS : ships
    FULFILLMENT_ORDERS ||--o{ SHIPMENT_TRACKINGS : tracked_by
    FULFILLMENT_ITEMS ||--o{ ITEM_SERIAL_NUMBERS : records
    SUPPLIERS ||--o{ FULFILLMENT_ORDERS : fulfills

    PAYMENTS ||--o{ PAYMENT_WEBHOOK_EVENTS : receives
    PAYMENTS ||--o{ REFUNDS : issues
    LEDGER_TRANSACTIONS ||--o{ LEDGER_ENTRIES : balances

    REPAIR_TICKETS ||--o{ REPAIR_INTAKE_MEDIA : documents
    REPAIR_TICKETS ||--o{ REPAIR_QUOTES : proposes
    REPAIR_QUOTES ||--o{ REPAIR_QUOTE_LINES : details
    REPAIR_TICKETS ||--o{ FULFILLMENT_ORDERS : requests_part
    REPAIR_TICKETS ||--o{ RMA_CASES : opens
    FULFILLMENT_ITEMS ||--o{ RMA_CASES : claims

    OUTBOX_EVENTS ||--o{ AUDIT_LOGS : traces
```

### 3.2 Máquinas de Estado Estrictas (`stateDiagram-v2`)

#### A) Ciclo de Vida de Orden Padre y Pago

```mermaid
stateDiagram-v2
    [*] --> DRAFT_CART
    DRAFT_CART --> RESERVED_PENDING_PAYMENT: "reserve_inventory_atomic() + preAuthLiveCheck()"
    RESERVED_PENDING_PAYMENT --> EXPIRED_RELEASED: "TTL 15 min vencido / usuario cancela"
    RESERVED_PENDING_PAYMENT --> PAYMENT_ACTION_REQUIRED: "3DS / OXXO / SPEI generado"
    PAYMENT_ACTION_REQUIRED --> EXPIRED_RELEASED: "Ventana de pago expirada"
    PAYMENT_ACTION_REQUIRED --> PAID_VERIFYING_FRAUD: "Webhook pago verificado (HMAC + Idempotente)"
    RESERVED_PENDING_PAYMENT --> PAID_VERIFYING_FRAUD: "Webhook pago verificado (HMAC + Idempotente)"

    PAID_VERIFYING_FRAUD --> MANUAL_FRAUD_REVIEW: "fraud_risk_score >= HIGH"
    PAID_VERIFYING_FRAUD --> FULFILLMENT_IN_PROGRESS: "fraud_risk_score < HIGH (dispara Outbox split-order)"
    MANUAL_FRAUD_REVIEW --> FULFILLMENT_IN_PROGRESS: "Staff aprueba + registra audit_log"
    MANUAL_FRAUD_REVIEW --> REFUNDED: "Staff rechaza por fraude (reembolso + libera stock)"

    FULFILLMENT_IN_PROGRESS --> PARTIALLY_FULFILLED: "Al menos 1 sub-orden enviada o entregada"
    FULFILLMENT_IN_PROGRESS --> COMPLETED: "Todas las sub-órdenes entregadas"
    PARTIALLY_FULFILLED --> COMPLETED: "Restantes entregadas o reembolsadas"
    PARTIALLY_FULFILLED --> PARTIALLY_REFUNDED: "Sub-orden fallida reembolsada"
    FULFILLMENT_IN_PROGRESS --> CANCELLED_REFUNDED: "Todas las sub-órdenes fallaron"
```

#### B) Ciclo de Vida de Sub-Orden Dropshipping vs Local vs Taller

```mermaid
stateDiagram-v2
    [*] --> PENDING_ROUTING
    PENDING_ROUTING --> QUEUED_FOR_SUPPLIER: "Destino = Dropshipping"
    PENDING_ROUTING --> PICKING_LOCAL: "Destino = Bodega Tienda"
    PENDING_ROUTING --> WAITING_BUILD_BENCH: "Destino = Ensamblaje PC"

    QUEUED_FOR_SUPPLIER --> SUPPLIER_ACCEPTED: "API/EDI mayorista devuelve supplier_order_id"
    QUEUED_FOR_SUPPLIER --> SUPPLIER_FAILED_RETRY: "Timeout/5xx -> Reintento con backoff"
    SUPPLIER_FAILED_RETRY --> QUEUED_FOR_SUPPLIER: "Reintento < max_attempts"
    SUPPLIER_FAILED_RETRY --> REROUTING_BACKUP_SUPPLIER: "Sin stock o circuit breaker abierto"
    REROUTING_BACKUP_SUPPLIER --> QUEUED_FOR_SUPPLIER: "Proveedor B disponible dentro de margen"
    REROUTING_BACKUP_SUPPLIER --> FAILED_REQUIRES_REFUND: "Sin stock viable -> Reembolso parcial + alerta"

    SUPPLIER_ACCEPTED --> IN_TRANSIT: "Webhook o polling recibe guía tracking"
    PICKING_LOCAL --> READY_FOR_PICKUP_OR_COURIER: "Serial escaneado y empacado"
    READY_FOR_PICKUP_OR_COURIER --> IN_TRANSIT: "Entregado a paquetería local"
    READY_FOR_PICKUP_OR_COURIER --> DELIVERED: "Recogido en mostrador (OTP/Firma)"
    IN_TRANSIT --> DELIVERED: "Confirmación entrega carrier"
    DELIVERED --> RMA_OPENED: "Cliente abre garantía/DOA dentro de ventana"
```

#### C) Ciclo de Vida de Ticket de Reparación en Taller

```mermaid
stateDiagram-v2
    [*] --> INTAKE_DRAFT
    INTAKE_DRAFT --> CHECKED_IN: "Fotos >= 2 + Checklist físico + Seriales capturados"
    CHECKED_IN --> DIAGNOSING: "Técnico asignado toma equipo"
    DIAGNOSING --> QUOTED_AWAITING_APPROVAL: "Cotización versionada enviada (mano de obra + piezas)"
    QUOTED_AWAITING_APPROVAL --> WAITING_PARTS: "Cliente aprueba con OTP/firma y requiere dropshipping/pedido"
    QUOTED_AWAITING_APPROVAL --> REPAIR_IN_PROGRESS: "Cliente aprueba y piezas en tienda (o solo labor)"
    QUOTED_AWAITING_APPROVAL --> CANCELLED_RETURN_UNREPAIRED: "Cliente rechaza cotización"
    WAITING_PARTS --> REPAIR_IN_PROGRESS: "Refacción recibida y ligada al ticket"
    REPAIR_IN_PROGRESS --> QA_STRESS_TESTING: "Pruebas térmicas/voltaje/estabilidad completadas"
    QA_STRESS_TESTING --> READY_FOR_PAYMENT_AND_PICKUP: "Factura/link de pago emitido y notificado en Realtime"
    READY_FOR_PAYMENT_AND_PICKUP --> DELIVERED_UNDER_WARRANTY: "Pago liquidado + acta de entrega firmada"
```

### 3.3 Secuencia End-to-End del Checkout Híbrido (`sequenceDiagram`)

```mermaid
sequenceDiagram
    autonumber
    actor U as "Cliente (Browser)"
    participant Web as "App Web / BFF (Equipo 1)"
    participant Sec as "Seguridad & Antifraude (Equipo 5)"
    participant Drop as "Dropshipping Live Check (Equipo 2)"
    participant DB as "Postgres + RLS + Outbox (Equipo 3)"
    participant Pay as "Pasarela Stripe/Local (Equipo 4)"
    participant Q as "Queue Worker (Equipo 6 & 2)"
    participant Sup as "API Proveedor Mayorista"
    participant RT as "Realtime Engine"

    U->>Web: "POST /api/checkout/prepare (cart_id, shipping_addr)"
    Web->>Sec: "verifySessionAndRateLimit(req)"
    Web->>DB: "Lee items + precios actuales locales"
    Web->>Drop: "verifyLiveSupplierAvailability(dropship_items)"
    Drop->>Sup: "GET /live-stock-price (timeout 2.5s)"
    Sup-->>Drop: "Stock=8, Costo=$240 USD"
    Drop-->>Web: "OK + margen neto verificado"
    Web->>DB: "RPC reserve_inventory_atomic(cart_id, TTL=15m)"
    DB-->>Web: "order_id + reservation_ids + server_total_cents"
    Web->>Pay: "createPaymentIntent(order_id, amount_cents, idempotency_key)"
    Pay-->>Web: "client_secret"
    Web-->>U: "client_secret + resumen verificado"

    U->>Pay: "Confirma tarjeta vía Elements/3DS (PCI SAQ-A)"
    Pay-->>U: "Redirige a /orders/123?status=processing"

    Note over Pay,DB: "La redirección NO confirma la compra; solo el Webhook."

    Pay->>Sec: "POST /webhooks/stripe (Firma HMAC + Timestamp)"
    Sec->>Sec: "verifyWebhookSignature() + checkReplayWindow()"
    Sec->>Pay: "handleVerifiedPaymentWebhook()"
    Pay->>DB: "TX: insert payment_webhook_events (UNIQUE) + update order=PAID + insert ledger_entries + insert outbox_events"
    DB-->>RT: "Notifica canal privado user:order:123 -> PAID"
    RT-->>U: "UI cambia instantáneamente a 'Pago Confirmado'"

    Q->>DB: "Poll/Push Outbox: ORDER_PAID_DISPATCH"
    Q->>Sec: "evaluateOrderFraudRisk(order_id)"
    alt "Riesgo Alto"
        Q->>DB: "Actualiza order=MANUAL_FRAUD_REVIEW + alerta Staff"
    else "Riesgo Bajo/Medio"
        Q->>Drop: "splitAndDispatchOrder(order_id)"
        Drop->>Sup: "POST /orders (con idempotency_key de sub-orden)"
        Sup-->>Drop: "201 Created (supplier_order_id)"
        Drop->>DB: "TX: fulfillment_order=SUPPLIER_ACCEPTED + snapshot costo"
        DB-->>RT: "Notifica canal privado user:order:123 -> PREPARANDO ENVÍO"
        RT-->>U: "UI muestra progreso del envío en tiempo real"
    end
```

---

## 4. Entregables Exactos por Equipo: Tipo de Código, Estructura y Funciones Obligatorias

Para que al final todo encaje sin conflictos ni ambigüedades, cada equipo entrega un **tipo específico de código**, exporta **exactamente** las funciones contractuales listadas aquí y respeta sus fronteras prohibidas.

---

### Equipo 0 — Núcleo de Contratos y Dominio Puro (`packages/contracts` y `packages/domain`)

* **Quién lo mantiene:** Arquitecto de Integración + 1 representante de Backend/Frontend.
* **Qué tipo de código entrega:**
  * Esquemas de validación **Zod** y tipos TypeScript inferidos (`z.infer<...>`).
  * **Funciones 100% puras** (cero llamadas a DB, cero `fetch`, cero `process.env`, cero fechas implícitas `new Date()` sin inyección) para cálculos monetarios, márgenes, compatibilidad de hardware PC y transiciones de máquina de estados.
  * Catálogo de errores de dominio tipados (`DomainError`, `InsufficientStockError`, `IncompatibleBuildError`, `MarginViolationError`, `FraudBlockedError`, `InvalidStateTransitionError`).
* **Qué tiene PROHIBIDO hacer:** Importar clientes de SQL, SDKs de Stripe/proveedores, React, Node `fs`/`http` o librerías con efectos secundarios.

#### Estructura de archivos a entregar
```text
packages/contracts/src/
├── money.ts              # MoneyCents branded type, CurrencyISO
├── catalog.ts            # MasterProductDTO, SupplierOfferDTO, PcSpecsDTO
├── cart-checkout.ts      # CartItemInput, PreparedCheckoutDTO, SplitOrderPlanDTO
├── payments.ts           # PaymentIntentRequest, VerifiedWebhookEvent, LedgerEntryDTO
├── repair.ts             # RepairTicketDTO, RepairQuoteDTO, RmaClaimDTO
├── events.ts             # OutboxEventSchema (discriminated union de todos los eventos)
├── errors.ts             # Códigos estándar de error HTTP/Dominio
└── index.ts

packages/domain/src/
├── money-math.ts         # Aritmética segura en centavos, porcentajes en basis points (bps)
├── pricing-engine.ts     # Cálculo de floor price, margen neto, costos landed
├── pc-compatibility.ts   # Motor determinista de reglas de compatibilidad hardware
├── state-machines.ts     # Grafos de transición válidos para Order, Fulfillment, Payment, Repair
└── index.ts
```

#### Funciones exactas obligatorias (`packages/domain`)
1. `toMoneyCents(integerCents: number, currency: CurrencyISO): MoneyCents`
   * Valida que `Number.isSafeInteger(integerCents)` sea `true`; lanza error si llega un float (`19.99`).
2. `addMoney(a: MoneyCents, b: MoneyCents): MoneyCents` / `applyBasisPoints(amount: MoneyCents, bps: number): MoneyCents`
   * Redondeo bancario determinista (*half-even* o *ceil* explícito según regla fiscal/margen) sin usar floats inseguros.
3. `calculateSafeRetailPrice(input: PricingInput): PricingResult`
   * **Entrada:** `{ supplierCostCents, estimatedShippingCents, paymentFeeBps, paymentFixedFeeCents, taxBps, rmaReserveBps, targetMarginBps, minMarginBps, competitorPriceCents? }`
   * **Retorno:** `{ floorPriceCents, recommendedRetailCents, projectedNetProfitCents, projectedMarginBps, isSellable }`
   * **Garantía:** Si `recommendedRetailCents < floorPriceCents`, fuerza `isSellable: false` (`R-DROP-02`).
4. `validatePcBuildCompatibility(components: PcBuildComponentInput[]): CompatibilityReport`
   * **Entrada:** Lista de componentes con sus `PcSpecsDTO` (socket, chipset, RAM type/speed/slots, PSU watts/rail 12V, GPU length mm/TDP/PCIe connectors, Case max GPU mm/radiator/form factor, Cooler TDP/height mm).
   * **Retorno:** `{ compatible: boolean, blockers: CompatibilityIssue[], warnings: CompatibilityWarning[], estimatedPeakWattage: number, recommendedPsuWattage: number }`
   * **Uso:** Lo llama la UI en tiempo real para feedback inmediato **y** el servidor al preparar el checkout (`R-DROP-05`).
5. `assertValidOrderTransition(current: OrderStatus, next: OrderStatus): void` y equivalentes `assertValidFulfillmentTransition`, `assertValidPaymentTransition`, `assertValidRepairTransition`.
   * Lanza `InvalidStateTransitionError` si la arista no existe en el grafo oficial (`R-PAY-03`).

---

### Equipo 1 — Página Web, PC Builder, Portal Cliente y BFF (`apps/web`)

* **Qué tipo de código entrega:**
  * Páginas **Next.js App Router** (Server Components para SEO del catálogo de PCs/componentes e ISR con revalidación controlada, Client Components hidratados solo donde hay interactividad).
  * `proxy.ts` en la raíz de `src/` (convención moderna de Next.js 16+ en lugar de `middleware.ts` legacy) para verificación ligera de sesión, inyección de `correlation_id` y cabeceras CSP/HSTS.
  * **BFF (Backend-for-Frontend)** en Route Handlers (`/api/**`) y Server Actions corriendo sobre **Node.js 24 LTS** (nunca Edge runtime para lógica con DB/pagos/proveedores).
  * Hooks reactivos tipados que se suscriben a canales Realtime autorizados (`useRealtimeAvailability`, `useRealtimeOrderStatus`, `useRealtimeRepairBoard`).
* **Qué tiene PROHIBIDO hacer:**
  * Calcular o confiar en totales enviados desde el cliente (`R-ARCH-03`).
  * Importar credenciales privadas (`SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_SECRET_KEY`, llaves de proveedores) en componentes `"use client"`.
  * Hablar directamente con las APIs de los mayoristas desde el navegador o desde componentes visuales.
  * Marcar órdenes como pagadas en la ruta de retorno `/checkout/success`.

#### Estructura de archivos a entregar
```text
apps/web/src/
├── proxy.ts                              # Guard de sesión, cabeceras CSP/Security, correlation_id
├── app/
│   ├── (storefront)/
│   │   ├── page.tsx                      # Home + destacados (SSR/ISR)
│   │   ├── productos/[slug]/page.tsx     # Ficha producto + estado stock reactivo
│   │   ├── armar-pc/page.tsx             # Configurador PC Builder interactivo
│   │   └── carrito/page.tsx              # Carrito híbrido (dropship + local + armado)
│   ├── (checkout)/
│   │   ├── checkout/page.tsx             # Checkout con Stripe Elements / pasarela tokenizada
│   │   └── orden/[id]/page.tsx           # Seguimiento en tiempo real de sub-órdenes
│   ├── (workshop-portal)/
│   │   ├── reparaciones/page.tsx         # Solicitud de cita / tracker por código
│   │   └── reparaciones/[ticketId]/page.tsx # Tablero live + aprobación OTP de cotización + fotos
│   ├── (admin)/
│   │   ├── admin/ordenes/page.tsx        # Gestión split-orders, revisión antifraude, DLQ
│   │   ├── admin/taller/page.tsx         # Recepción fotos, asignación técnicos, QA
│   │   └── admin/proveedores/page.tsx    # Salud de mayoristas, kill-switch, márgenes
│   └── api/
│       ├── checkout/prepare/route.ts     # POST prepara orden + reserva + PaymentIntent
│       ├── pc-builder/validate/route.ts  # POST validación autoritativa de compatibilidad
│       ├── repair/approve-quote/route.ts # POST aprobación con OTP/token
│       └── admin/**                      # Rutas protegidas por requireStaffWithMFA()
├── components/
│   ├── pc-builder/                       # Selectores por categoría + medidor de Watts/compatibilidad
│   ├── checkout/                         # PaymentForm (tokenizado) + desglose de envíos split
│   └── realtime/                         # Subscripciones seguras con revalidación al reconectar
└── lib/
    └── bff-client.ts                     # Wrappers tipados hacia @repo/db, @repo/payments, @repo/security
```

#### Funciones exactas obligatorias (`apps/web`)
1. `proxy(request: NextRequest): Promise<NextResponse>` en `src/proxy.ts`
   * Adjunta `x-correlation-id`, aplica CSP estricta (`frame-src` solo Stripe/MercadoPago), valida cookie de sesión en rutas privadas `/cuenta`, `/admin`, `/taller` sin exponer secretos.
2. `POST /api/checkout/prepare` (`prepareCheckoutHandler(req: NextRequest): Promise<NextResponse<PreparedCheckoutDTO>>`)
   * Valida input con Zod -> verifica Rate Limit (`Equipo 5`) -> verifica compatibilidad si es `pc_build` (`Equipo 0`) -> llama `verifyLiveSupplierAvailability()` (`Equipo 2`) -> llama `reserveInventoryAtomic()` (`Equipo 3`) -> llama `createPaymentIntentForOrder()` (`Equipo 4`) -> retorna `clientSecret` + desglose oficial de centavos y sub-envíos.
3. `POST /api/pc-builder/add-to-cart` (`addPcBuildToCartAction(payload: PcBuildCartInput): Promise<ActionResult>`)
   * Ejecuta `validatePcBuildCompatibility()` en servidor, agrupa piezas bajo un `build_group_id` y opcionalmente añade el SKU de servicio `LOCAL_PC_ASSEMBLY`.
4. `POST /api/repair/[ticketId]/approve-quote` (`approveRepairQuoteHandler(req: NextRequest): Promise<NextResponse>`)
   * Verifica OTP/token de un solo uso -> llama a `Equipo 7` para pasar cotización a aprobada y disparar compra de refacción si es dropshipping.
5. `useRealtimeOrderTracker(orderId: string): { order: OrderStatusDTO | null; subOrders: FulfillmentStatusDTO[]; connectionState: 'live' | 'reconnecting' }`
   * Hook React que escucha el canal privado de `orderId` y, ante evento `reconnect`, hace `fetch` a `/api/orders/${orderId}` para evitar perder eventos durante cortes de red (`R-DB-03`).

---

### Equipo 2 — Sistema de Dropshipping y Motor de Hardware (`packages/dropshipping` y `apps/workers`)

* **Qué tipo de código entrega:**
  * Un patrón **Adapter / Port** estricto (`SupplierAdapter`) para que agregar un mayorista nuevo (Ingram Micro, CVA, CT, TD SYNNEX, Amazon/AliExpress Business, etc.) sea implementar una clase aislada sin tocar el resto del sistema.
  * Pipelines de **Ingesta de Catálogo** (delta sync por feed completo + polling rápido de stock/precio para SKUs calientes).
  * **Smart Order Router** (elige entre inventario local vs proveedores disponibles optimizando margen neto, SLA y costos de envío combinados).
  * **Order Dispatcher & Tracking Synchronizer** (envía órdenes al proveedor con idempotencia, detecta fallos, re-enruta al proveedor B y actualiza guías).
* **Qué tiene PROHIBIDO hacer:**
  * Cobrar tarjetas o tocar tablas de pagos (`payments`, `ledger_entries`).
  * Confiar en títulos de texto para cruzar productos (siempre usa `MPN` + marca normalizada o `EAN/UPC`).
  * Publicar HTML crudo de proveedores sin sanitizar.

#### Estructura de archivos a entregar
```text
packages/dropshipping/src/
├── ports/
│   └── supplier-adapter.interface.ts     # Contrato único para todos los proveedores
├── adapters/
│   ├── supplier-a-rest.adapter.ts        # Ejemplo mayorista REST API
│   ├── supplier-b-sftp-xml.adapter.ts    # Ejemplo mayorista feed XML/SFTP + correo EDI
│   └── mock-sandbox.adapter.ts           # Simulador determinista para pruebas y caos
├── catalog/
│   ├── normalizer.ts                     # Mapeo MPN/UPC, sanitización HTML, specs parser
│   └── catalog-sync.service.ts           # Diff incremental y emisión coalescida a Realtime
├── routing/
│   ├── smart-router.ts                   # Selección Local vs Proveedor A vs B + split-order
│   └── live-check.service.ts             # Verificación síncrona pre-checkout con cache corto
├── fulfillment/
│   ├── dispatcher.service.ts             # Envío idempotente de orden al proveedor + failover
│   ├── tracking-sync.service.ts          # Polling/webhook de guías y estados de paquetería
│   └── circuit-breaker.ts                # Aislamiento automático de proveedores inestables
└── index.ts
```

#### Funciones exactas obligatorias (`packages/dropshipping`)
1. **Interfaz obligatoria `SupplierAdapter`:**
   * `fetchCatalogDelta(cursor?: string): Promise<AsyncIterable<RawSupplierProduct>>`
   * `fetchLiveQuote(items: Array<{ supplierSku: string; qty: number }>, destZip: string): Promise<LiveSupplierQuote[]>`
   * `placePurchaseOrder(cmd: SupplierPurchaseCommand): Promise<SupplierPurchaseAck>` (DEBE enviar `cmd.idempotencyKey` como referencia de orden del cliente al mayorista para evitar órdenes duplicadas si hay timeout de red).
   * `fetchOrderTracking(supplierOrderId: string): Promise<SupplierTrackingUpdate>`
   * `requestSupplierRma(cmd: SupplierRmaCommand): Promise<SupplierRmaAck>`
2. `syncSupplierCatalogBatch(supplierId: string, correlationId: string): Promise<CatalogSyncSummary>`
   * Descarga feed, sanitiza HTML (`Equipo 5`), cruza `MPN`/`EAN` contra `master_products`, aplica colchón de stock (`R-DROP-03`), calcula `floorPriceCents` (`Equipo 0`), escribe diffs en batch y solo marca eventos coalescidos si cambió `is_sellable` o `retail_price_cents` (`R-DB-05`).
3. `verifyLiveSupplierAvailability(items: DropshipCheckItem[], destZip: string): Promise<LiveVerificationResult>`
   * Llamada acotada por timeout estricto (`<= 2500ms`, `Promise.allSettled`). Verifica stock real y que el costo actualizado no rompa el margen mínimo. Si un proveedor está en circuito abierto, evalúa automáticamente el proveedor de respaldo.
4. `planSplitFulfillmentOrders(orderItems: OrderLineInput[], shippingAddress: AddressDTO): Promise<SplitOrderPlanDTO>`
   * Algoritmo de optimización: agrupa ítems para minimizar número de envíos pagados (ej. si el ítem X y el ítem Y están ambos en Proveedor A aunque X esté 2% más barato en Proveedor B, evalúa si 1 solo flete de A sale más barato que 2 fletes A+B). Produce la estructura exacta de `fulfillment_orders`.
5. `dispatchFulfillmentOrderToSupplier(fulfillmentOrderId: string, correlationId: string): Promise<DispatchResult>`
   * Revisa kill-switch (`R-OPS-03`), verifica circuit breaker (`R-DROP-08`), registra intento en `supplier_purchase_attempts` (idempotente), invoca `adapter.placePurchaseOrder()`, guarda snapshot de costo y `supplier_order_id`. Si falla por stock agotado, invoca `attemptBackupSupplierReroute()` o dispara `ISSUE_PARTIAL_REFUND` a `Equipo 4`.
6. `syncActiveShipmentsTracking(batchLimit: number): Promise<TrackingSyncStats>`
   * Consulta proveedores con órdenes en estado `SUPPLIER_ACCEPTED` / `IN_TRANSIT`, normaliza eventos de paqueterías (FedEx, DHL, Estafeta, UPS, Paquetexpress) y actualiza `shipment_trackings` disparando notificación Realtime al cliente.

---

### Equipo 3 — Base de Datos Reactiva en Tiempo Real (`packages/db`)

* **Qué tipo de código entrega:**
  * **Migraciones SQL idempotentes y ordenadas** (esquema completo en PostgreSQL 16+, restricciones `CHECK`, índices compuestos/parciales, triggers).
  * **Políticas Row-Level Security (RLS)** auditadas para cada tabla expuesta.
  * **Funciones almacenadas PL/pgSQL (`RPCs`)** para las operaciones críticas que exigen atomicidad (`reserve_inventory_atomic`, `commit_payment_and_emit_outbox`, `record_balanced_ledger_tx`).
  * **SDK tipado de acceso (`packages/db`)** con clientes separados (`createUserScopedClient` con JWT del usuario bajo RLS vs `createServiceWorkerClient` exclusivo para workers en servidor), manejo de pooling serverless y wrapper tipado de canales Realtime privados.
* **Qué tiene PROHIBIDO hacer:**
  * Usar `user_metadata` dentro de cualquier política RLS o función de autorización (`R-SEC-02`).
  * Usar `auth.role()` en políticas RLS (usar siempre cláusulas explícitas `TO authenticated` o `TO anon`).
  * Crear vistas SQL sin `WITH (security_invoker = true)`.
  * Agregar `SECURITY DEFINER` a funciones expuestas en `public` sin validación explícita de identidad/permisos y esquema privado.

#### Extracto Canónico de Reglas SQL Obligatorias (Referencia para Equipo 3)

```sql
-- 1. Restricciones físicas de inventario local (R-DB-02)
CREATE TABLE public.local_inventory (
  master_product_id UUID PRIMARY KEY REFERENCES public.master_products(id),
  stock_on_hand     INTEGER NOT NULL DEFAULT 0 CHECK (stock_on_hand >= 0),
  stock_reserved    INTEGER NOT NULL DEFAULT 0 CHECK (stock_reserved >= 0),
  reorder_point     INTEGER NOT NULL DEFAULT 2 CHECK (reorder_point >= 0),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_reserved_le_on_hand CHECK (stock_reserved <= stock_on_hand)
);

-- 2. RLS estricto basado en app_metadata y propiedad explícita (R-SEC-02)
ALTER TABLE public.repair_tickets ENABLE ROW LEVEL SECURITY;

CREATE POLICY "clientes_ven_sus_propios_tickets"
ON public.repair_tickets
FOR SELECT
TO authenticated
USING (
  (SELECT auth.uid()) = customer_id
  OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician')
);

CREATE POLICY "solo_staff_actualiza_tickets"
ON public.repair_tickets
FOR UPDATE
TO authenticated
USING (
  COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician')
)
WITH CHECK (
  COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician')
);

-- 3. Vista segura respetando RLS del invocador (R-SEC-02)
CREATE VIEW public.v_public_catalog_availability
WITH (security_invoker = true) AS
SELECT
  mp.id,
  mp.slug,
  mp.name,
  mp.category,
  COALESCE(li.stock_on_hand - li.stock_reserved, 0) AS local_available_qty
FROM public.master_products mp
LEFT JOIN public.local_inventory li ON li.master_product_id = mp.id
WHERE mp.is_active = true;
```

#### Funciones SQL (`RPC`) y TypeScript obligatorias (`packages/db`)
1. `RPC reserve_inventory_atomic(p_order_id UUID, p_items JSONB, p_ttl_minutes INT): JSONB` (PL/pgSQL)
   * Ordena los `master_product_id` ascendentemente antes de `SELECT ... FOR UPDATE` (previene deadlocks entre carritos simultáneos con productos cruzados!).
   * Incrementa `stock_reserved` en `local_inventory` y crea filas `inventory_reservations (status = 'ACTIVE', expires_at = now() + ttl)` tanto para local como para locks virtuales de dropshipping.
   * Si falta 1 unidad en cualquier ítem, hace `ROLLBACK` total y devuelve error tipado `INSUFFICIENT_STOCK`.
2. `RPC commit_payment_and_emit_outbox(p_provider TEXT, p_provider_event_id TEXT, p_order_id UUID, p_amount_cents BIGINT, p_currency TEXT, p_raw_payload JSONB): JSONB` (PL/pgSQL)
   * Inserta en `payment_webhook_events` con `ON CONFLICT (provider, provider_event_id) DO NOTHING`. Si ya existía, retorna `{ already_processed: true }` inmediatamente (`R-PAY-02`).
   * Verifica que `p_amount_cents === order.total_cents` y `p_currency === order.currency` (nunca aceptar pagos parciales falsos).
   * Convierte `inventory_reservations` de `ACTIVE` a `COMMITTED`, descuenta `stock_on_hand` y `stock_reserved` simultáneamente en `local_inventory`.
   * Inserta asientos contables balanceados en `ledger_entries` y escribe evento `ORDER_PAID_DISPATCH` en `outbox_events` dentro de la misma transacción ACID.
3. `RPC release_expired_reservations(p_batch_limit INT): INT` (PL/pgSQL)
   * Ejecutada cada 60 segundos por cron/schedule: busca `inventory_reservations WHERE status = 'ACTIVE' AND expires_at < now() FOR UPDATE SKIP LOCKED`, libera `stock_reserved`, marca reserva como `EXPIRED` y orden como `EXPIRED_RELEASED`.
4. `subscribeToPrivateOrderChannel(client: TypedDbClient, orderId: string, onEvent: (evt: OrderRealtimeEvent) => void): RealtimeSubscription`
   * Suscripción autenticada con validación RLS de Realtime, zero PII sensible en el payload y callback de re-sincronización al reconectar.

---

### Equipo 4 — Pasarela de Pagos y Libro Contable (`packages/payments` y `apps/api-webhooks`)

* **Qué tipo de código entrega:**
  * Interfaz `PaymentGatewayAdapter` con implementaciones para **Stripe** (tarjetas internacionales/3DS/ApplePay/GooglePay) y **Pasarela Local** (ej. MercadoPago/OpenPay/SPEI para pagos locales en efectivo/transferencia/MSI).
  * Servicio `api-webhooks` completamente aislado del frontend para procesar webhooks sin bloqueos de UI.
  * **Motor de Libro Contable de Doble Partida (`LedgerService`)** que asegura que cada peso/dólar entrante, comisión de Stripe, costo pagado al mayorista, envío, impuesto y reembolso cuadre a cero.
* **Qué tiene PROHIBIDO hacer:**
  * Guardar o loguear números de tarjeta, CVV o fechas de expiración (`R-SEC-01`).
  * Confirmar una orden desde una respuesta síncrona de navegador sin verificación criptográfica servidor-a-servidor (`R-PAY-01`).
  * Usar floats en conversiones o cálculos de comisiones (`R-ARCH-01`).

#### Estructura de archivos a entregar
```text
packages/payments/src/
├── ports/
│   └── payment-gateway.interface.ts      # Contrato unificado Stripe / MercadoPago / Local
├── adapters/
│   ├── stripe.adapter.ts                 # PaymentIntents, 3DS, manual capture, refunds, webhook verify
│   └── local-gateway.adapter.ts          # Transferencias SPEI / OXXO / MercadoPago
├── orchestrator/
│   ├── payment-orchestrator.service.ts   # Creación de intentos, captura post-confirmación, reembolsos
│   └── webhook-processor.service.ts      # Verificación + despacho hacia commit_payment_and_emit_outbox
├── ledger/
│   ├── double-entry-ledger.service.ts    # Registro y validación de asientos contables (sum == 0)
│   └── accounts.ts                       # Catálogo de cuentas (CASH_CLEARING, REVENUE, COGS_SUPPLIER, TAX_PAYABLE, GATEWAY_FEES, RMA_RESERVE)
└── index.ts

apps/api-webhooks/src/
├── routes/
│   ├── stripe.webhook.ts                 # Lee body crudo (raw Buffer!) -> verifySignature -> process
│   └── local-gateway.webhook.ts
```

#### Funciones exactas obligatorias (`packages/payments`)
1. `createPaymentIntentForOrder(input: { orderId: string; userId: string; gateway: 'stripe' | 'local'; captureMode: 'automatic' | 'manual'; correlationId: string }): Promise<PaymentClientInitDTO>`
   * Lee el `total_cents` autoritativo directamente desde `orders` en Postgres (ignora cualquier monto enviado por parámetros).
   * Genera `idempotencyKey = sha256(orderId + ':' + attemptNo)`.
   * Crea el intent en la pasarela guardando `gateway_payment_id` en `payments`.
2. `handleRawGatewayWebhook(gateway: 'stripe' | 'local', rawBody: Buffer, headers: Record<string, string>): Promise<WebhookProcessResult>`
   * **Crítico:** Recibe `rawBody: Buffer` sin parseo previo (el middleware JSON de Express/Fastify rompe la firma HMAC de Stripe si re-serializa el string!).
   * Llama a `verifyWebhookSignature()` (`Equipo 5`), mapea el evento normalizado y ejecuta `commit_payment_and_emit_outbox()` (`Equipo 3`).
3. `captureAuthorizedPayment(orderId: string, correlationId: string): Promise<CaptureResult>`
   * Usado cuando la tienda opera en modo `AUTH_THEN_CAPTURE` (`R-PAY-05`): captura fondos solo después de que `Equipo 2` confirma aceptación del mayorista.
4. `issuePartialFulfillmentRefund(input: { fulfillmentOrderId: string; reason: RefundReason; actorId: string; correlationId: string }): Promise<RefundDTO>`
   * Calcula exactamente los centavos de ítems + impuestos proporcionales + ajuste de envío de la sub-orden fallida/cancelada, verifica que `total_refunded <= payment.captured_cents`, ejecuta refund en pasarela con idempotency key, escribe asiento inverso en `ledger_entries` y auditoría.
5. `recordBalancedLedgerTransaction(tx: { referenceType: string; referenceId: string; entries: Array<{ accountCode: LedgerAccount; direction: 'DEBIT' | 'CREDIT'; amountCents: MoneyCents }> }): Promise<void>`
   * Verifica antes de tocar DB que `SUM(DEBIT) === SUM(CREDIT)` (`R-PAY-04`); si no suma cero exacto, aborta con excepción crítica.

---

### Equipo 5 — Sistemas de Seguridad, Identidad, Antifraude y Auditoría (`packages/security`)

* **Qué tipo de código entrega:**
  * Guards de autenticación y RBAC estricto (`requireAuthenticatedUser`, `requireStaffWithMFA`).
  * **Motor Antifraude de Hardware (`FraudScoringEngine`)** adaptado a PCs/GPUs/Laptops (alto riesgo de reventa ilícita y contracargos).
  * Rate Limiters distribuidos en Redis (por IP, por `user_id`, por `card_bin` o intentos de checkout).
  * Utilidades criptográficas (verificación HMAC en tiempo constante, cifrado AES-256-GCM para guardar tokens/passwords de proveedores en DB, firma de enlaces OTP para aprobación de taller).
  * Sanitizador HTML/URL anti-XSS y anti-SSRF para feeds de proveedores y fotos.
  * **Audit Logger inmutable**.
* **Qué tiene PROHIBIDO hacer:**
  * Usar comparaciones `===` en firmas HMAC o tokens secretos (usar siempre `crypto.timingSafeEqual`).
  * Permitir consultas a APIs internas o metadatos de nube (`127.0.0.1`, `10.0.0.0/8`, `169.254.169.254`) al descargar imágenes o XML de proveedores (`R-SEC-07`).

#### Estructura de archivos a entregar
```text
packages/security/src/
├── auth/
│   ├── session-guards.ts                 # requireAuth(), requireStaffWithMFA(), getRoleFromAppMetadata()
│   └── otp-tokens.ts                     # Tokens firmados de un solo uso para taller/entrega en tienda
├── fraud/
│   ├── fraud-engine.service.ts           # Scoring de riesgo pre-despacho (0 a 100)
│   └── fraud-rules.ts                    # Reglas de alto ticket, velocidad, AVS/3DS, email desechable
├── rate-limit/
│   └── sliding-window-limiter.ts         # Limitador Redis para login, checkout, webhook y API pública
├── crypto/
│   ├── webhook-hmac.ts                   # Verificación timing-safe + ventana anti-replay (5 min)
│   └── envelope-encryption.ts            # Cifrado AES-256-GCM de credenciales de mayoristas y PII
├── sanitization/
│   ├── html-sanitizer.ts                 # Limpieza de descripciones de mayoristas (DOMPurify/isomorphic)
│   └── ssrf-url-guard.ts                 # Validación DNS/IP antes de fetch de catálogos/imágenes
├── audit/
│   └── audit-logger.service.ts           # Registro append-only forense (R-SEC-08)
└── index.ts
```

#### Funciones exactas obligatorias (`packages/security`)
1. `requireStaffWithMFA(req: RequestContext, allowedRoles: StaffRole[]): Promise<AuthenticatedStaff>`
   * Valida JWT en servidor (jamás decodificado sin verificar firma), lee rol de `app_metadata` (nunca `user_metadata`), comprueba nivel `aal2` (MFA verificado) y lanza `401/403` tipado si falla.
2. `verifyHmacWebhook(input: { rawBody: Buffer; signatureHeader: string; secret: string; toleranceSeconds?: number }): WebhookVerificationResult`
   * Valida timestamp dentro de ventana (`<= 300s`), calcula HMAC-SHA256 sobre `${timestamp}.${rawBody}` y compara con `crypto.timingSafeEqual`.
3. `evaluateOrderFraudRisk(orderSnapshot: FraudEvaluationInput): Promise<FraudDecision>`
   * **Reglas hardware PC:**
     * Monto > `$500 USD` + primera compra + envío distinto a facturación (+35 pts)
     * 3+ intentos fallidos de tarjeta en últimos 30 min (+45 pts)
     * Email temporal/desechable (+25 pts)
     * País IP distinto al BIN de tarjeta o proxy/TOR conocido (+30 pts)
     * Múltiples cuentas con misma dirección de entrega en 24h (+40 pts)
   * **Retorno:** `{ score: number, riskLevel: 'LOW' | 'MEDIUM' | 'HIGH', triggeredRules: string[], action: 'AUTO_APPROVE' | 'REQUIRE_3DS' | 'HOLD_FOR_MANUAL_REVIEW' }`
4. `enforceRateLimit(key: string, policy: 'AUTH_LOGIN' | 'CHECKOUT_PREPARE' | 'REPAIR_QUOTE_OTP' | 'PUBLIC_CATALOG'): Promise<RateLimitResult>`
   * Lanza `429 Too Many Requests` con `Retry-After` cuando excede umbral.
5. `sanitizeExternalSupplierHtml(dirtyHtml: string): string` & `assertSafeExternalUrl(url: string): Promise<URL>`
   * Resuelve DNS y bloquea rangos IPv4/IPv6 privados/loopback/link-local antes de permitir cualquier descarga de imagen o feed remoto.
6. `encryptProviderSecret(plaintext: string, keyVersion: number): EncryptedBlob` / `decryptProviderSecret(blob: EncryptedBlob): string`
   * AES-256-GCM con IV aleatorio único por operación y tag de autenticación.
7. `writeAuditLog(entry: AuditLogInput): Promise<void>`
   * Persiste actor, acción, entidad, diff `before`/`after` (enmascarando tokens), `ip_hash` y `correlation_id`.

---

## 5. Módulos Complementarios Críticos (6 al 9)

Un proyecto profesional de dropshipping + tienda física falla en producción cuando solo se construye lo visible (web, pagos, proveedor) y se olvidan las piezas que mantienen vivo el negocio día a día.

### Módulo 6 — Motor de Colas Durables, Outbox y Resiliencia (`packages/queue`)
* **Por qué es indispensable:** Si la API del proveedor tarda 12 segundos o devuelve error 503 cuando el cliente ya pagó, no puedes perder esa orden ni bloquear la petición del webhook de Stripe.
* **Qué entrega:** Publisher del patrón Outbox (`outbox_poller`), consumidores idempotentes con backoff exponencial + jitter, Dead Letter Queue (DLQ) con interfaz de re-procesamiento en Admin y gestor de Kill-Switches.
* **Funciones exactas obligatorias:**
  1. `relayPendingOutboxEvents(batchSize: number): Promise<number>` — Lee `outbox_events WHERE status = 'PENDING' FOR UPDATE SKIP LOCKED`, publica al bus de colas y marca `DISPATCHED`.
  2. `registerIdempotentConsumer<TTopic>(topic: OutboxTopic, handler: (msg: TTopic, ctx: JobContext) => Promise<void>): WorkerHandler` — Registra clave de procesamiento en `processed_queue_jobs`, maneja reintentos (1m, 5m, 15m, 1h) y envía a `dead_letter_jobs` tras agotar intentos disparando alerta.
  3. `replayDeadLetterJob(dlqId: string, adminActorId: string): Promise<void>` — Permite a operaciones reintentar una orden fallida tras corregir el problema (ej. recargar crédito en el mayorista).

### Módulo 7 — Taller Local, Armado de PCs a Medida y RMA/Garantías (`packages/repair-rma`)
* **Por qué es indispensable:** Une los mundos de venta online y negocio local físico ("PC Tienda y Reparación").
* **Qué entrega:** Flujo de recepción de equipos con fotos obligatorias, gestor de cotizaciones versionadas con firma/OTP del cliente, vínculo entre reparación y pedido dropshipping de refacciones, inventario de números de serie y motor de RMA (DOA / garantía de proveedor vs garantía de mano de obra local).
* **Funciones exactas obligatorias:**
  1. `checkInRepairDevice(input: RepairIntakeInput): Promise<RepairTicketDTO>` — Valida `photos.length >= 2` (`R-REP-01`), guarda seriales, genera código de seguimiento para portal Realtime.
  2. `createRepairQuote(ticketId: string, lines: RepairQuoteLineInput[], technicianId: string): Promise<{ quoteId: string; approvalOtpToken: string }>` — Separa `PART_LOCAL`, `PART_DROPSHIP` y `LABOR` (`R-REP-04`), envía enlace seguro al cliente.
  3. `approveRepairQuoteByCustomer(ticketId: string, quoteId: string, otpCode: string): Promise<QuoteApprovalResult>` — Verifica OTP, y si existen líneas `PART_DROPSHIP`, crea la orden interna/cliente vinculada (`linked_repair_ticket_id`) para pedir la refacción al proveedor automáticamente tras el anticipo/pago.
  4. `registerDispatchedSerials(fulfillmentItemId: string, serialNumbers: string[], staffId: string): Promise<void>` — Registra números de serie escaneados antes de entregar/enviar (`R-REP-03`).
  5. `openRmaClaim(input: RmaClaimInput): Promise<RmaCaseDTO>` — Verifica que el `serial_number` coincida con el vendido originalmente, distingue si el caso va contra proveedor dropshipping (`adapter.requestSupplierRma()`) o garantía interna de taller, y genera tracking de retorno.

### Módulo 8 — Observabilidad, Alertas y Conciliación Financiera (`packages/observability`)
* **Por qué es indispensable:** En dropshipping puedes estar perdiendo dinero por una comisión mal configurada, un webhook roto o un feed de proveedor desfasado sin darte cuenta hasta fin de mes.
* **Qué entrega:** Logger estructurado JSON con OpenTelemetry, métricas de SLA por mayorista, alertas en tiempo real (Slack/Discord/Email crítico) y job nocturno de triple conciliación.
* **Funciones exactas obligatorias:**
  1. `createScopedLogger(context: { correlationId: string; module: string; actorId?: string }): StructuredLogger` — Enmascara automáticamente PII (correos parciales, teléfonos) y prohíbe loguear tokens/secretos.
  2. `reconcileDailyFinancials(targetDateISO: string): Promise<ReconciliationReport>` — Cruza `orders` pagadas vs transacciones liquidaciones de Stripe/MercadoPago vs facturas de mayoristas + `ledger_entries`. Emite alerta `CRITICAL` si `discrepancyCents !== 0` (`R-PAY-07`).
  3. `evaluateSupplierHealthAlerts(): Promise<void>` — Calcula tasa de rechazo de stock post-compra por mayorista; si supera umbral, abre circuito o degrada prioridad en el Smart Router.

### Módulo 9 — Fiscalidad, Impuestos Dinámicos y Facturación (`packages/tax-billing`)
* **Por qué es indispensable:** La mezcla de venta de hardware físico, dropshipping nacional/importación y servicios de mano de obra tiene implicaciones fiscales distintas según el país/estado (ej. IVA 16%, Sales Tax por estado destino en EE. UU., CFDI o factura electrónica).
* **Qué entrega:** Calculadora fiscal determinista en checkout, generador de comprobantes/facturas solo tras captura definitiva y retención documental.
* **Funciones exactas obligatorias:**
  1. `calculateOrderTaxes(lines: TaxableLineInput[], destinationAddress: AddressDTO): Promise<TaxCalculationDTO>` — Retorna desglose exacto de impuesto en centavos por ítem y por servicio (`LABOR` vs `HARDWARE`).
  2. `emitElectronicInvoice(orderId: string): Promise<InvoiceArtifactDTO>` — Solo ejecutable si la orden está `PAID` / `CAPTURED` y fuera de retención antifraude.

---

## 6. Protocolo de Integración Final y Criterios de Aceptación (Definition of Done)

Para garantizar que cuando todos los equipos terminen sus módulos **el sistema entero funcione unido al primer ensamblaje**, se sigue estrictamente este contrato de ensamblaje.

### 6.1 Matriz de Contratos entre Equipos (Quién depende de Quién)

| Productor (Entrega) | Consumidor (Usa) | Contrato Exacto de Integración |
| :--- | :--- | :--- |
| **Equipo 0** (`contracts`, `domain`) | **Todos (1 al 9)** | Schemas Zod, `MoneyCents`, `validatePcBuildCompatibility()`, `calculateSafeRetailPrice()`, máquinas de estado. |
| **Equipo 3** (`db`) | **Equipos 1, 2, 4, 5, 6, 7, 8** | Tipos SQL generados, `reserve_inventory_atomic()`, `commit_payment_and_emit_outbox()`, clientes tipados `userClient` vs `workerClient`. |
| **Equipo 5** (`security`) | **Equipos 1, 2, 4, 7** | `requireStaffWithMFA()`, `verifyHmacWebhook()`, `evaluateOrderFraudRisk()`, `enforceRateLimit()`, `writeAuditLog()`. |
| **Equipo 2** (`dropshipping`) | **Equipos 1, 6, 7** | `verifyLiveSupplierAvailability()`, `planSplitFulfillmentOrders()`, `dispatchFulfillmentOrderToSupplier()`. |
| **Equipo 4** (`payments`) | **Equipos 1, 2, 6, 8** | `createPaymentIntentForOrder()`, `captureAuthorizedPayment()`, `issuePartialFulfillmentRefund()`, `recordBalancedLedgerTransaction()`. |
| **Equipo 6** (`queue`) | **Equipos 2, 4, 7, 8, 9** | Outbox poller + eventos `ORDER_PAID_DISPATCH`, `SUBORDER_FAILED_REFUND`, `REPAIR_PART_REQUESTED`, `INVOICE_REQUESTED`. |
| **Equipo 7** (`repair-rma`) | **Equipos 1, 2, 4** | Creación de tickets, aprobación OTP, solicitud de `fulfillment_order` ligada a reparación, apertura de RMA. |

### 6.2 Orden Cronológico de Construcción y Ensamblaje

No se construye de arriba hacia abajo; se integra por capas verificables en CI:

1. **Fase 0 — Contratos Congelados (Semana 1):** Equipo 0 publica `packages/contracts` y `packages/domain` con tests unitarios al 100%. Todos los demás equipos trabajan contra estos tipos desde el día 1.
2. **Fase 1 — Cimientos de Datos y Seguridad (Semana 2-3):** Equipo 3 despliega esquema SQL + RLS + RPCs atómicas + Realtime privado; Equipo 5 conecta Auth/MFA, Rate Limiter, HMAC y Audit Log. **Hito de integración 1:** Un test automatizado intenta leer datos de otro usuario vía RLS y falla como esperado; 50 peticiones concurrentes intentan reservar la última unidad local y exactamente 1 gana.
3. **Fase 2 — Motor de Pagos y Bus Outbox (Semana 4-5):** Equipo 4 entrega Stripe/Pasarela Sandbox + Webhooks idempotentes + Ledger; Equipo 6 conecta el Outbox Poller y DLQ. **Hito de integración 2:** Enviar el mismo webhook de Stripe 10 veces en paralelo produce exactamente 1 pago, 1 asiento contable balanceado y 1 evento en cola.
4. **Fase 3 — Dropshipping + Taller Local (Semana 6-8):** Equipo 2 entrega `MockSandboxAdapter` + primer `SupplierAdapter` real + Smart Router; Equipo 7 entrega flujo de recepción/cotización/RMA. **Hito de integración 3:** Una orden mixta (1 pieza local + 1 pieza proveedor + 1 servicio armado) se divide automáticamente, despacha al proveedor mock, re-enruta si el proveedor A rechaza y reembolsa parcialmente si ambos agotan stock.
5. **Fase 4 — Storefront, PC Builder y Portales Realtime (Semana 9-11):** Equipo 1 conecta toda la interfaz web sobre los BFF endpoints reales y canales Realtime privados. **Hito de integración 4:** Dos navegadores ven cambiar el stock local y el estado de una reparación en `< 500ms` sin recargar página y sin ver PII ajena.
6. **Fase 5 — Observabilidad, Impuestos y Caos Pre-Producción (Semana 12):** Equipos 8 y 9 conectan conciliación nocturna, alertas y facturación. Se ejecutan pruebas de caos antes de abrir a tráfico real.

### 6.3 Los 12 Errores Mortales al Integrar (Checklist de Prevención)

1. **Parsear el body del webhook como JSON antes de verificar HMAC** -> Rompe `Stripe-Signature`. *(Solución: `apps/api-webhooks` lee siempre el stream/Buffer crudo).*
2. **Deadlocks en reservas concurrentes** -> Carrito 1 compra `[A, B]` y Carrito 2 compra `[B, A]`. *(Solución: ordenar siempre por `master_product_id ASC` dentro de `reserve_inventory_atomic`).*
3. **Confiar en `user_metadata` para dar rol de técnico/admin** -> Cualquier cliente edita sus metadatos y entra al panel. *(Solución: usar `app_metadata` + MFA + RLS verificado en CI).*
4. **Disparar `Realtime` masivo por cada fila durante el sync de 30,000 productos** -> Tumba la DB. *(Solución: coalescencia de diffs solo para cambios reales de disponibilidad/precio).*
5. **Calcular envío único para 3 productos que salen de 3 almacenes distintos** -> El envío se come todo el margen. *(Solución: `planSplitFulfillmentOrders()` suma fletes por sub-orden proyectada antes del checkout).*
6. **Olvidar colchón de seguridad en stock de mayoristas** -> Vender la última unidad mientras otro distribuidor la compra. *(Solución: `buffer_minimo >= 2` + `verifyLiveSupplierAvailability()`).*
7. **Llamar a la API lenta del proveedor dentro de la transacción SQL** -> Pool agotado en 10 segundos. *(Solución: Outbox asíncrono).*
8. **No usar `idempotency_key` al enviar la orden al mayorista** -> Un retry por timeout compra y envía 2 GPUs al mismo cliente pagando tú la segunda. *(Solución: `supplier_purchase_attempts` + reference ID único).*
9. **Permitir que la página `/success` marque la orden como pagada** -> Fraude trivial por URL. *(Solución: Webhook-first finality).*
10. **Dejar que un usuario cancele o cambie una cotización de taller después de pagada** -> Descuadre operativo. *(Solución: máquina de estados con versionado inmutable).*
11. **Vistas SQL sin `security_invoker = true`** -> Bypass accidental de RLS. *(Solución: linter SQL + `db advisors` en CI).*
12. **No hacer conciliación financiera diaria** -> Descubrir meses después un bug en comisiones o reembolsos. *(Solución: `reconcileDailyFinancials()` obligatorio cada noche).*

### 6.4 Suite de Pruebas Obligatoria para Declarar "Listo para Producción"

Ningún despliegue a producción se aprueba si alguno de estos 6 grupos de pruebas falla en staging:

* **1. Suite de Concurrencia (`test:concurrency`):** 100 hilos paralelos disparando `/api/checkout/prepare` sobre un producto con `stock_on_hand = 3`. Resultado exigido: exactamente **3** reservas `ACTIVE`, **97** errores `INSUFFICIENT_STOCK`, `stock_reserved === 3`, jamás negativos.
* **2. Suite de Idempotencia y Webhooks Fuera de Orden (`test:webhooks`):** Enviar `charge.refunded` antes de `payment_intent.succeeded`, enviar el mismo evento 5 veces seguidas, enviar firma alterada y enviar timestamp de hace 10 minutos. Resultado exigido: 0 cobros/órdenes duplicadas, firma alterada -> `401`, replay -> `401`, estado final consistente.
* **3. Suite Negativa de Seguridad y RLS (`test:security`):** Intentar con JWT de Cliente A leer orden o ticket de Cliente B; intentar mutar `user_metadata.role = 'admin'`; intentar inyectar `<script>` en feed XML de proveedor; intentar URL SSRF `http://169.254.169.254/latest/meta-data` en avatar/imagen de producto; intentar entrar a `/admin` sin MFA. Resultado exigido: 100% bloqueado (`401`/`403`/`0 rows`).
* **4. Suite de Contratos y Mocks de Proveedores (`test:contracts`):** Simular proveedor con timeout de 10s, respuesta 500, subida súbita de precio de 20% en `live-check` y cancelación parcial post-compra. Resultado exigido: checkout aborta amablemente antes de cobrar si sube el precio; tras pago, failover al proveedor B o reembolso parcial exacto al centavo + asiento en ledger balanceado.
* **5. Suite de Compatibilidad PC Builder y Taller (`test:domain`):** Probar combinaciones inválidas (CPU AM5 + Board B550, RAM DDR4 + Board Z790, GPU 340mm + Gabinete 300mm, PSU 450W + RTX 4090) e intentar iniciar reparación sin fotos o sin aprobación OTP de cotización. Resultado exigido: rechazo determinista en UI y en backend.
* **6. Suite E2E Completa (`test:e2e`):** Recorrido real en staging desde selección en PC Builder -> Checkout mixto (local + dropship + armado) -> Pago tarjeta prueba 3DS -> Webhook -> Split-Order -> Actualización de tracking en Realtime -> Solicitud de RMA con serial registrado -> Conciliación nocturna con `discrepancyCents === 0`.

---

> [!TIP]
> **Siguiente Paso Práctico:** Una vez que el equipo valide las definiciones de negocio pendientes (país fiscal de operación, pasarela local secundaria y los 1 o 2 mayoristas iniciales con API/feed disponible), el paso inmediato es crear la **Fase 0** (`packages/contracts` + `packages/domain` + `packages/db` migración inicial) en este repositorio para que todos los módulos empiecen a construirse sobre contratos compilados.


---

## Anexo A — Localización México e Integración con CT Internacional (`CT-Connect` API 1.0.11)

> [!NOTE]
> **Referencia dedicada del Equipo 2:** La especificación íntegra de endpoints, payloads, códigos HTTP y firmas exactas del adaptador **CT-CONNECT (v1.0.11)** se encuentra en el archivo dedicado del repositorio: `docs/ct-connect-especificacion-equipo.md`.

### A.1 Decisiones Fijadas por el Contexto CT Internacional (México)

Al elegir **CT Internacional (`CT-Connect` v1.0.11)** como mayorista inicial, quedan resueltas las principales definiciones operativas del sistema:

1. **Jurisdicción, Moneda y Fiscalidad (`packages/tax-billing`):**
   * Operación en **México** (`MXN`, IVA 16%, soporte de **CFDI 4.0** usando `cfdi: "G01"` por defecto y aprovechando el campo **`codigoSAT`** devuelto por `GET /existencia/detalle/:codigo/:almacen`, además del campo **`uuid`** ("UUID del pedido") devuelto por `GET /pedido/estatus/:folio`).
   * Soporte obligatorio de **conversión USD -> MXN** usando `GET /pedido/tipoCambio` y `tipoCambio` por SKU.
2. **Pasarelas de Pago (`packages/payments`):**
   * **Stripe** (tarjetas Visa/Mastercard/Amex, Apple Pay/Google Pay, 3DS2) + **Pasarela Local México** (**MercadoPago** o **OpenPay/Conekta** para **SPEI**, **OXXO** y MSI locales).
   * *Regla crítica para pagos offline (SPEI/OXXO):* No generar `POST /pedido` (apartado con crédito CT `tipoPago: "99"`) sino hasta recibir el webhook acreditado del pago, evitando retener línea de crédito o generar cancelaciones por las **48 horas** de vigencia de `POST /pedido`.
3. **Logística y Almacenes en México:**
   * CT opera con múltiples almacenes regionales (`01A` a `49A`), exige **un solo código `almacen` por cada `POST /pedido`**, acepta guías propias vía `POST /pedido/guias` y entrega dimensiones + códigos de barras (`peso`, `largo`, `alto`, `ancho`, `UPC`, `EAN`) en `GET /paqueteria/volumetria/:codigo`.

---

### A.2 Reglas Inquebrantables Específicas para `CT-Connect` (`R-CT`)

| ID | Regla Inquebrantable | Motivo Técnico / Financiero | Mecanismo Obligatorio |
| :--- | :--- | :--- | :--- |
| **R-CT-01** | **Egreso por IP Fija Whitelisteada y Header `x-auth`.** Todas las llamadas usan el header **`x-auth`** (no `Authorization: Bearer`) saliendo desde una IP estática autorizada ante `ecom@ctin.com.mx`. | Evita rechazos `401`/bloqueo en producción desde IPs efímeras y errores de autenticación por nombre de cabecera incorrecto. | `CtHttpClient` inyecta `x-auth` y sale por `CT_EGRESS_PROXY_URL` / NAT Gateway con IP fija. |
| **R-CT-02** | **Token JWT Cacheado y Renovación Single-Flight.** Obtener token vía `POST /cliente/token` (`{ email, cliente, rfc }`), reutilizarlo en Redis y renovar 1 sola vez ante `401`. | Evita latencia extra y límites `429` documentados en endpoints de catálogo. | `CtTokenProvider` en `packages/dropshipping`. |
| **R-CT-03** | **Colchón Cambiario sobre `GET /pedido/tipoCambio`.** Todo SKU en `USD` convierte a `MXN` con el `tipoCambio` vigente de CT + margen de protección cambiaria. | Protege contra variaciones del USD entre checkout y facturación final (`respuestaCT.tipoDeCambio`). | Sync periódico en `system_currency_rates` + `calculateSafeRetailPrice()`. |
| **R-CT-04** | **Split por Almacén CT (`01A`..`49A`) y Referencia Entera `idPedido`.** Si una compra requiere piezas en almacenes distintos sin consolidación posible, dividir en N `POST /pedido`, usando una secuencia entera única en `idPedido` (`integer`). | `POST /pedido` solo acepta un campo `almacen` string y un `idPedido` entero (no UUID). | `supplier_numeric_ref BIGINT` en `fulfillment_orders` + `CtWarehouseRouter`. |
| **R-CT-05** | **Flujo Coordinado `POST /pedido` -> `POST /pedido/confirmar` -> `POST /pedido/guias` (Ventana < 48h).** Validar `respuestaCT.errores.length === 0` (incluso con HTTP `200`), capturar pago, confirmar antes de 48h y adjuntar guías calculadas con `GET /paqueteria/volumetria/:codigo`. | CT cancela pedidos no confirmados tras 48 horas y puede regresar errores de negocio dentro de HTTP `200`. | Orquestación transaccional en `CtConnectAdapter` + `Queue`. |
| **R-CT-06** | **Trazabilidad Automática de Series y Barcodes.** Vincular `UPC`/`EAN` desde `GET /paqueteria/volumetria/:codigo` y capturar seriales por factura vía `GET /serie/detalle/:factura`. | Cierra el circuito de catálogo maestro (`R-DROP-01`) y garantías/RMA (`R-REP-03`). | `syncCtSerialsByInvoice()` alimentando `item_serial_numbers`. |

---

### A.3 Estructura y Endpoints Verificados (`packages/dropshipping/src/adapters/ct-online/`)

```text
packages/dropshipping/src/adapters/ct-online/
├── ct.config.ts                  # CT_BASE_URL, CT_EMAIL, CT_CLIENTE, CT_RFC, CT_EGRESS_PROXY
├── ct.schemas.ts                 # Validación Zod de los 14 endpoints de API-CONNECT 1.0.11
├── ct.token-provider.ts          # POST /cliente/token + cache Redis + retry único en 401
├── ct.http-client.ts             # Header x-auth, proxy IP fija, rate limiter anti-429 y circuit breaker
├── ct.warehouse-router.ts        # Selección óptima entre almacenes 01A..49A
├── ct.adapter.ts                 # Implementación de SupplierAdapter
└── ct.adapter.test.ts            # Contract tests y mocks de Sandbox
```

| Operación del Contrato | Endpoint Verificado (`API-CONNECT 1.0.11`) | Estado del Contrato |
| :--- | :--- | :--- |
| Token JWT | `POST /cliente/token` (`email`, `cliente`, `rfc`) — Sandbox: `http://sandbox.ctonline.mx/cliente/token` | Completo (validar TTL JWT en Sandbox). |
| Catálogo global / promos | `GET /existencia/promociones` y `GET /existencia/promociones/:codigo` | Completo (`almacenes` con clave dinámica + `promocion.vigente.{ini,fin}`). |
| Stock y detalle por almacén | `GET /existencia/:codigo`, `GET /existencia/:codigo/:almacen`, `GET /existencia/:codigo/TOTAL`, `GET /existencia/detalle/:codigo/:almacen` | Completo (`promocion` con `descuentoPrecio`/`descuentoPorcentaje`/`fechaInicio`/`fechaFin`, y `codigoSAT`). |
| Solicitar / Confirmar / Guías | `POST /pedido` (`envio`, `producto`), `POST /pedido/confirmar`, `POST /pedido/guias` (`guia`, `paqueteria`, `archivo`) | Completo (validar en Sandbox `codigoPostal` con cero inicial y Base64 en `archivo`). |
| Tracking, Cambio, Volumetría y Series | `GET /pedido/listar`, `GET /pedido/estatus/:folio`, `GET /pedido/detalle/:folio`, `GET /pedido/tipoCambio`, `GET /paqueteria/volumetria/:codigo`, `GET /serie/detalle/:factura` | Completo (`UPC`, `EAN`, `codigoSAT` y `series[]` parseados con coerción string/number). |
