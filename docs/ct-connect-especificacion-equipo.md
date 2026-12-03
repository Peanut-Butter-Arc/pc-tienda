# Especificación Técnica de Integración: CT-CONNECT (API v1.0.11)
## Guía Oficial y Contrato de Código para el Equipo 2 (Dropshipping — CT Internacional)

> **Propósito:** Este documento concentra la referencia oficial de **API-CONNECT (v1.0.11)** de **CT Internacional**, junto con las reglas arquitectónicas obligatorias, estructuras de datos, adaptadores y pruebas que debe entregar el sub-equipo encargado de conectar **PC Tienda y Reparación** con CT.

---

## 1. Datos Generales y Reglas de Conexión

| Concepto | Valor / Regla Documentada |
| :--- | :--- |
| **Versión documentada** | `API-CONNECT 1.0.11` |
| **Portal de referencia** | `https://api.ctonline.mx/` |
| **Sandbox conocido** | `http://sandbox.ctonline.mx` (confirmar URL base exacta de producción con el asesor de CT: `ecom@ctin.com.mx`) |
| **Protocolo y Formato** | REST sobre HTTP/HTTPS con payload `application/json` |
| **Autenticación en llamadas** | Header **`x-auth`** con el JWT devuelto por `POST /cliente/token` *(Importante: NO usa `Authorization: Bearer`)* |
| **Requisito de infraestructura** | IP fija autorizada en producción y registro activo como distribuidor CT |

### Códigos HTTP y Esquemas Estándar de Respuesta Documentados

#### Esquema Unificado de Error (`400`, `401`, `404`, `408`, `410`, `429`, `503`)
Todos los endpoints de `API-CONNECT 1.0.11` documentan el mismo contrato de error en `application/json`:
```json
{
  "errorCode": "string",
  "errorMessage": "string",
  "errorReference": "string"
}
```
- `400` — Fallo en la búsqueda / Error en solicitud de Orden de Compra.
- `401` — Usuario no autorizado (token inválido, expirado o sin permisos).
- `404` — Error en la solicitud de Orden de Compra (folio no encontrado).
- `408` — Usuario no autorizado / Timeout en `POST /pedido`.
- `410` — Error en la solicitud de Orden de Compra (`POST /pedido/confirmar`, `POST /pedido/guias`).
- `429` — Límite de peticiones excedido en `GET /existencia/promociones` *(la doc muestra etiqueta "Usuario no autorizado", pero HTTP `429` debe tratarse como rate limit con backoff)*.
- `503` — Mantenimiento de los servicios de CT (el *Circuit Breaker* debe abrirse automáticamente ante `503`).

#### Esquema Unificado de Confirmación Exitosa (`okCode`)
Usado en `POST /pedido/confirmar` y `POST /pedido/guias`:
```json
{
  "okCode": "string",
  "okMessage": "string",
  "okReference": "string"
}
```

> **Alerta Crítica de Validación (Schema vs Sample JSON):** En la documentación oficial de CT, el *Response Schema* declara `codigoSAT`, `UPC`, `EAN` y `series[]` como `string`, pero varios ejemplos JSON devuelven números sin comillas (`"UPC": 97855070081`, `"series": [123456789]`). Además, `envio.codigoPostal` y `envio.telefono` aparecen como `number` en los ejemplos de `POST /pedido`, y existen **dos estructuras distintas de `promocion`** (`/existencia/promociones` usa `{ precio, vigente: { ini, fin } }`, mientras `/existencia/detalle/:codigo/:almacen` usa `{ almacen, codigoArticulo, articulo, fechaInicio, fechaFin, descuentoPrecio, descuentoPorcentaje }`). **Regla obligatoria:** `ct.schemas.ts` debe usar coerción segura a string y validar ambos formatos de promoción explícitamente.

---

## 2. Referencia Exacta de Endpoints (API-CONNECT 1.0.11)

### 2.1 Autenticación

#### `POST /cliente/token` — Generación de token
* **Descripción:** Genera un token JWT válido y vigente usando las 3 credenciales asignadas por el representante de CT.
* **Headers:** `Content-Type: application/json` (sin `x-auth`).
* **Request Body (`application/json`, requerido):**
  * `email` (`string`, requerido): Correo registrado como cliente CT.
  * `cliente` (`string`, requerido): Número de cliente CT (ej. `"HMO0000"`).
  * `rfc` (`string`, requerido): RFC registrado en CT (ej. `"XX10XX100X1XX01"`).

```json
// Request Sample
{
  "email": "nuevo.usuario@dominio.com",
  "cliente": "HMO0000",
  "rfc": "XX10XX100X1XX01"
}

// Response 200 Sample
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "time": "2023-11-23T18:30:02.046Z"
}

// Response 503 Sample (Mantenimiento)
{
  "errorCode": "5033",
  "errorMessage": "Servicio no disponible, estamos en mantenimiento",
  "errorReference": "Estimado cliente, nuestros servicios se encuentran en mantenimiento, por favor intenta más tarde!"
}
```
* **Servidor Sandbox oficial:** `http://sandbox.ctonline.mx/cliente/token`
* **Respuestas:** `200`, `401`, `503`.

---

### 2.2 Artículos (Catálogo, Precios, Promociones y Existencias)

> Todos los endpoints de esta sección requieren el header **`x-auth: <token>`**.

#### 1) `GET /existencia/promociones` — Listado completo de productos
* **Uso:** Ingesta periódica de catálogo completo para verificar existencia, promociones y precio.
* **Respuestas:** `200`, `401`, `429`, `503`.
```json
// Response 200 Sample
[
  {
    "codigo": "ACCBLC010",
    "precio": 6.14,
    "moneda": "USD",
    "almacenes": [
      {
        "promocion": {
          "precio": 5.37,
          "vigente": {
            "ini": "2019-01-19T07:00:00.000Z",
            "fin": "2019-02-01T07:00:00.000Z"
          }
        },
        "14A": 2
      },
      {
        "promocion": {
          "precio": 5.37,
          "vigente": {
            "ini": "2019-01-19T07:00:00.000Z",
            "fin": "2019-02-01T07:00:00.000Z"
          }
        },
        "46A": 2
      }
    ]
  }
]
```
> **Ojo al parsear `almacenes`:** La clave del almacén (`"14A"`, `"46A"`) viene como **propiedad dinámica** dentro del objeto junto con `"promocion"` opcional (`{ precio, vigente: { ini, fin } }`).
> **Nota de ingeniería:** Por el tamaño del catálogo y el riesgo de `429`, **prohibido** llamar este endpoint desde peticiones de usuarios del storefront. Solo lo ejecuta el worker de sincronización en segundo plano.

#### 2) `GET /existencia/:codigo` — Existencia por código en todos los almacenes
* **Parámetro (`codigo` requerido):** Clave CT del artículo.
* **Respuestas:** `200`, `401`, `503`.
* **Comportamiento:** Devuelve un diccionario indexado por clave de almacén (en el ejemplo oficial: `01A` hasta `49A`).
```json
// Response 200 Sample (extracto)
{
  "01A": { "existencia": 2774 },
  "02A": { "existencia": 0 },
  "03A": { "existencia": 801 },
  "48A": { "existencia": 35 },
  "49A": { "existencia": 0 }
}
```

#### 3) `GET /existencia/:codigo/:almacen` — Existencia de artículo en un almacén
* **Parámetros:** `codigo` (`string`, requerido), `almacen` (`string`, opcional en doc).
* **Respuestas:** `200`, `400`, `401`, `503`.
```json
// Response 200 Sample
[
  {
    "almacen": "01A",
    "existencia": 2774
  }
]
```

#### 4) `GET /existencia/detalle/:codigo/:almacen` — Detalle completo por almacén
* **Parámetros:** `codigo` (`string`, requerido), `almacen` (`string`, requerido).
* **Response Schema (`200`, Array):**
  * `precio` (`number`): Valor numérico del artículo en CT.
  * `moneda` (`"USD" | "MXN"`): Moneda del precio.
  * `tipoCambio` (`number`): Tipo de Cambio actual.
  * `existencia` (`integer`): Total de existencias en el almacén.
  * `promocion` (`object`): Objeto con detalle de promoción (`almacen`, `codigoArticulo`, `articulo`, `fechaInicio`, `fechaFin`, `descuentoPrecio`, `descuentoPorcentaje`).
  * `codigoSAT` (`string`): Código SAT del producto (en ejemplos previos apareció numérico; usar coerción a string).
* **Respuestas:** `200`, `400`, `401`, `503`.
```json
// Response 200 Sample
[
  {
    "precio": 1521.47,
    "moneda": "MXN",
    "tipoCambio": 17.14,
    "existencia": 234,
    "promocion": {
      "almacen": "35A",
      "codigoArticulo": "MONDLL8360",
      "articulo": "MONITOR DELL 210-BTTL SE2426H",
      "fechaInicio": "2026-09-01T00:00:00.000Z",
      "fechaFin": "2026-09-25T00:00:00.000Z",
      "descuentoPrecio": 1484.21,
      "descuentoPorcentaje": 0
    },
    "codigoSAT": "43211900"
  }
]
```
> **Dato clave:** Este endpoint entrega **`codigoSAT`** (indispensable para facturación CFDI 4.0 en México), **`tipoCambio`**, **`moneda`** y **`promocion`**.

#### 5) `GET /existencia/:codigo/TOTAL` — Existencia total global
* **Parámetro:** `codigo` (`string`, requerido).
* **Respuestas:** `200`, `400`, `401`, `503`.
```json
// Response 200 Sample
{
  "existencia_total": 5696
}
```

#### 6) `GET /existencia/promociones/:codigo` — Promoción y precio por artículo
* **Parámetro:** `codigo` (`string`, requerido).
* **Respuestas:** `200`, `400`, `401`, `503`.
```json
// Response 200 Sample
{
  "codigo": "ACCBLC010",
  "precio": 6.14,
  "moneda": "USD",
  "almacenes": [
    {
      "14A": 2,
      "promocion": {
        "precio": 5.37,
        "vigente": {
          "ini": "2019-01-19T07:00:00.000Z",
          "fin": "2019-02-01T07:00:00.000Z"
        }
      }
    },
    {
      "46A": 2
    }
  ]
}
```

---

### 2.3 Orden de Compra

> Todos los endpoints de esta sección requieren el header **`x-auth: <token>`**.

#### 1) `POST /pedido` — Solicitar Pedido (Pre-orden / Apartado)
* **Regla oficial:** Es necesario consultar previamente existencias y precios con los servicios de Artículos.
* **Regla de expiración oficial:** Si el pedido no se confirma en **48 horas**, el sistema de CT lo cancela automáticamente.
* **Request Body (`application/json`, requerido):**
  * `idPedido` (`integer`, requerido): Número de referencia entero asignado por nuestra plataforma.
  * `almacen` (`string`, requerido): Código del almacén CT de donde se tomará la existencia (ej. `"01A"`).
  * `tipoPago` (`string`, requerido): Identificador de forma de pago (`"99"` = Crédito CT).
  * `cfdi` (`string`, requerido): Clave de uso CFDI (`"G01"` por defecto).
  * `envio` (`Array<Envio>`, requerido): Datos de envío (`nombre`, `direccion`, `entreCalles`, `noExterior`, `noInterior`, `colonia`, `estado`, `ciudad`, `codigoPostal`, `telefono`).
  * `producto` (`Array<Producto>`, requerido): Detalle por SKU (`cantidad`, `clave`, `precio`, `moneda`).

```json
// Request Sample
{
  "idPedido": 1,
  "almacen": "01A",
  "tipoPago": "99",
  "cfdi": "G01",
  "envio": [
    {
      "nombre": "Nombre ejemplo",
      "direccion": "guerrero",
      "entreCalles": " ",
      "noExterior": "164",
      "noInterior": "string",
      "colonia": "centro",
      "estado": "Sonora",
      "ciudad": "Hermosillo",
      "codigoPostal": 83000,
      "telefono": 6622112233
    }
  ],
  "producto": [
    {
      "cantidad": 1,
      "clave": "ACCMST4010",
      "precio": 54.35,
      "moneda": "MXN"
    }
  ]
}

// Response 200 Sample
{
  "idPedido": 1,
  "almacen": "01A",
  "tipoPago": "99",
  "envio": [
    {
      "nombre": "Nombre ejemplo",
      "direccion": "guerrero",
      "entreCalles": " ",
      "noExterior": "164",
      "noInterior": "string",
      "colonia": "centro",
      "estado": "Sonora",
      "ciudad": "Hermosillo",
      "codigoPostal": 83000,
      "telefono": 6622112233
    }
  ],
  "producto": [
    {
      "cantidad": 1,
      "clave": "ACCMST4010",
      "precio": 54.35,
      "moneda": "MXN"
    }
  ],
  "respuestaCT": {
    "pedidoWeb": "W01-000001",
    "tipoDeCambio": 20.5,
    "estatus": "Pendiente",
    "errores": []
  }
}
```
* **Respuestas:** `200`, `401`, `408`, `503`.

#### 2) `POST /pedido/confirmar` — Confirmar Pedido
* **Regla oficial:** Solo puede ejecutarse con el `folio` (`respuestaCT.pedidoWeb`) obtenido en `POST /pedido`, dentro de la ventana de **48 horas**.
* **Request Body (`application/json`, requerido):**
  * `folio` (`string`, requerido): Ej. `"W01-000001"`.
```json
// Response 200 Sample
{
  "okCode": "2000",
  "okMessage": "¡Ok, se procesó satisfactoriamente!",
  "okReference": "Se ha confirmado el pedido"
}
```
* **Respuestas:** `200`, `401`, `410`, `503`.

#### 3) `POST /pedido/guias` — Enviar Guías
* **Regla oficial:** Necesario si el cliente/distribuidor requiere asociar sus propias guías de paquetería a los pedidos solicitados (flujo estándar de dropshipping con guía generada por nuestra tienda).
* **Request Body (`application/json`, requerido):**
  * `folio` (`string`, requerido): Ej. `"W01-000001"`.
  * `guias` (`Array<Guia>`, requerido): Objetos con `{ guia, paqueteria, archivo }`.
```json
// Request Sample
{
  "folio": "W01-000001",
  "guias": [
    {
      "guia": "1012012012021021021021210210210210",
      "paqueteria": "estafeta",
      "archivo": "string"
    }
  ]
}

// Response 200 Sample
{
  "okCode": "2000",
  "okMessage": "¡Ok, se procesó satisfactoriamente!",
  "okReference": "Guías recibidas, el pedido se encuentra en proceso de envió"
}
```
* **Respuestas:** `200`, `401`, `410`, `503`.

#### 4) `GET /pedido/listar` — Listar Pedidos
* **Respuestas:** `200`, `400`, `401`, `503`.
```json
// Response 200 Sample
[
  {
    "idPedido": 1,
    "almacen": "01A",
    "tipoPago": "99",
    "envio": [
      {
        "nombre": "Nombre ejemplo",
        "direccion": "guerrero",
        "entreCalles": " ",
        "noExterior": "164",
        "noInterior": "string",
        "colonia": "centro",
        "estado": "Sonora",
        "ciudad": "Hermosillo",
        "codigoPostal": 83000,
        "telefono": 6622112233
      }
    ],
    "producto": [
      {
        "cantidad": 1,
        "clave": "ACCMST4010",
        "precio": 54.35,
        "moneda": "MXN"
      }
    ],
    "respuestaCT": {
      "pedidoWeb": "W01-000001",
      "tipoDeCambio": 20.5,
      "estatus": "Pendiente",
      "errores": []
    }
  }
]
```

#### 5) `GET /pedido/estatus/:folio` — Consultar Estatus
* **Parámetro:** `folio` (`string`, requerido).
* **Response Schema (`200`, Array):**
  * `status` (`string`): Respuesta positiva del estatus en el que se encuentra el pedido.
  * `folio` (`string`): Folio de pedido CT.
  * `uuid` (`string`): UUID del pedido (en la doc se describe como `"UUID del pedido"`).
* **Respuestas:** `200`, `401`, `404`, `503`.
```json
// Response 200 Sample
[
  {
    "status": "Confirmado",
    "folio": "W01-000001",
    "uuid": "string"
  }
]
```

#### 6) `GET /pedido/detalle/:folio` — Consultar Detalle
* **Parámetro:** `folio` (`string`, requerido).
* **Respuestas:** `200`, `401`, `404`, `503`.
* **Response `200`:** Misma estructura que la respuesta de `POST /pedido` (`idPedido`, `almacen`, `tipoPago`, `envio`, `producto`, `respuestaCT`).

---

### 2.4 Utilidades

> Todos los endpoints de esta sección requieren el header **`x-auth: <token>`**.

#### 1) `GET /pedido/tipoCambio` — Tipo de Cambio vigente CT
* **Respuestas:** `200`, `401`, `503`.
```json
// Response 200 Sample
{
  "tipoCambio": 21.1
}
```

#### 2) `GET /paqueteria/volumetria/:codigo` — Volumetría, UPC y EAN
* **Parámetro:** `codigo` (`string`, requerido).
* **Response Schema (`200`):**
  * `peso` (`number`): Peso en kilogramos.
  * `largo` (`number`): Largo en centímetros.
  * `alto` (`number`): Alto en centímetros.
  * `ancho` (`number`): Ancho en centímetros.
  * `UPC` (`string` en schema; ejemplo muestra número): Valor americano que representa el producto.
  * `EAN` (`string` en schema; ejemplo muestra número): Valor europeo que representa el producto.
* **Respuestas:** `200`, `401`, `503`.
```json
// Response 200 Sample
{
  "peso": 5.5,
  "largo": 40,
  "alto": 28.9,
  "ancho": 18,
  "UPC": 97855070081,
  "EAN": 17825670088
}
```
> **Doble utilidad crítica:** Provee dimensiones y peso para cotizar paquetería **y** proporciona `UPC` / `EAN` para vincular productos al catálogo maestro (`master_products`) sin depender del título.

#### 3) `GET /serie/detalle/:factura` — Consultar Series por Factura
* **Parámetro:** `factura` (`string`, requerido): Folio de la factura.
* **Response Schema (`200`, Array):**
  * `articulo` (`string`): Clave CT del producto.
  * `cantidad` (`integer`): Cantidad de productos.
  * `series` (`Array<string>`): Lista de números de serie asociados.
* **Respuestas:** `200`, `401`, `503`.
```json
// Response 200 Sample
[
  {
    "articulo": "MONSMG1140",
    "cantidad": 1,
    "series": [123456789]
  },
  {
    "articulo": "MONNCB060",
    "cantidad": 2,
    "series": [987654321, 1122334455]
  }
]
```

---

## 3. Reglas Inquebrantables de Ingeniería Derivadas de Esta API

El equipo encargado de CT-Connect **no puede entregar el módulo** sin cumplir estas 8 reglas descubiertas en el análisis de la especificación:

1. **Un solo almacén por cada `POST /pedido`:** El body de `POST /pedido` recibe un único string `"almacen": "01A"`. Si un armado de PC tiene 4 componentes y ninguno de los 49 almacenes tiene los 4 juntos, el **Smart Router** debe:
   * Primero intentar encontrar **el único almacén CT** que tenga stock suficiente de **todo** el pedido (aunque un ítem varíe ligeramente de almacén o sucursal más lejana, suele ser más barato que pagar 2 guías).
   * Si no existe un único almacén con todo, dividir automáticamente en **N `fulfillment_orders`**, una por cada código de almacén CT seleccionado, generando un `idPedido` entero diferente por cada sub-orden.
2. **Secuencia entera para `idPedido`:** `POST /pedido` exige `idPedido: integer`, no `UUID`. En Postgres (`packages/db`), la tabla `fulfillment_orders` debe tener una columna `supplier_numeric_ref BIGINT GENERATED ALWAYS AS IDENTITY` (o secuencia dedicada) que sirva como referencia numérica única para CT y permita detectar reintentos duplicados con `GET /pedido/listar`.
3. **Header `x-auth` y renovación segura de Token:** Crear un `CtTokenProvider` con cache en Redis + lock distribuido (`single-flight`). Si cualquier llamada devuelve `401`, invalida el token cacheado, regenera 1 vez con `POST /cliente/token` y reintenta la operación **solo 1 vez** antes de escalar error.
4. **Control de errores internos en `200 OK` (`respuestaCT.errores`):** Observar que `POST /pedido` puede responder HTTP `200` pero traer elementos dentro de `respuestaCT.errores: [...]`. El adaptador **debe** inspeccionar `respuestaCT.errores.length > 0` y tratarlo como rechazo de negocio, jamás asumir éxito solo por `status === 200`.
5. **Conversión segura a centavos (`MoneyCents`):** CT envía precios decimales (`6.14`, `1521.47`) y `tipoCambio` decimal (`17.14`, `21.1`). Todo monto que entra de CT se convierte inmediatamente en la frontera del adaptador (`Math.round(precio * 100)`) y, si `moneda === "USD"`, se multiplica por `tipoCambio * (1 + spreadCambiarioBps / 10000)` antes de pasar a `packages/domain`.
6. **Flujo coordinado de 2 pasos (`POST /pedido` -> `POST /pedido/confirmar`) y guías (`POST /pedido/guias`):**
   * **Tarjetas / Pagos instantáneos (Stripe / MercadoPago):**
     1. En `checkout/prepare`: consultar `GET /existencia/detalle/:codigo/:almacen` + `GET /paqueteria/volumetria/:codigo` para validar precio, existencia real y costo de guía.
     2. Crear pre-autorización de tarjeta (`AUTH_THEN_CAPTURE`).
     3. Ejecutar `POST /pedido` (genera `folio` ej. `W01-000001` en estatus `Pendiente`) -> si tiene `errores` o falta stock, cancelar intento de pago sin capturar al cliente.
     4. Capturar pago -> ejecutar `POST /pedido/confirmar` -> generar guía con paquetería (Skydropx/Envia/FedEx/Estafeta) -> ejecutar `POST /pedido/guias`.
   * **Pagos diferidos (SPEI / OXXO):** No ejecutar `POST /pedido` hasta recibir el webhook de pago acreditado, para no dejar apartados colgados en CT ni arriesgar cancelaciones o falta de liquidez de crédito CT (`tipoPago: "99"`).
7. **Sincronización escalonada anti-`429`:**
   * Job cada **15–30 min**: `GET /existencia/promociones` + `GET /pedido/tipoCambio` (máximo 1 llamada masiva; diff en memoria/DB).
   * Job bajo demanda / caché largo (7 días): `GET /paqueteria/volumetria/:codigo` solo para SKUs nuevos o sin dimensiones guardadas.
   * Tiempo real en checkout: `GET /existencia/detalle/:codigo/:almacen` únicamente para los 1–10 SKUs del carrito activo, con caché corto de 30–60 segundos en Redis.
8. **Egress Proxy con IP Fija:** Tanto Sandbox como Producción deben enrutar las peticiones de `CtHttpClient` a través de un egress estático whitelisteado ante CT.

---

## 4. Entregables Exactos del Equipo CT-Connect

El equipo debe entregar el paquete completo dentro de `packages/dropshipping/src/adapters/ct-online/`:

```text
packages/dropshipping/src/adapters/ct-online/
├── ct.config.ts                  # Validación Zod de env vars (CT_BASE_URL, CT_EMAIL, CT_CLIENTE, CT_RFC, CT_EGRESS_PROXY)
├── ct.schemas.ts                 # Esquemas Zod estrictos de Request/Response basados en API-CONNECT 1.0.11
├── ct.token-provider.ts          # Gestión de POST /cliente/token + cache Redis + refresh ante 401
├── ct.http-client.ts             # Fetch wrapper con header x-auth, proxy IP fija, timeout (3s lectura / 8s pedido) y rate limiter
├── ct.warehouse-router.ts        # Selección de almacén óptimo (01A..49A) y split por almacén cuando sea necesario
├── ct.adapter.ts                 # Implementación de SupplierAdapter (catálogo, live-check, pedido, confirmar, guías, tracking, series)
└── ct.adapter.test.ts            # Tests unitarios + contract tests contra fixtures de CT Sandbox
```

### Firmas Exactas que Debe Exportar `ct.adapter.ts`

1. `getAuthToken(forceRefresh?: boolean): Promise<string>`
2. `syncCatalogPromotionsAndRates(): Promise<{ updatedCount: number; tipoCambio: number }>`
   * Combina `GET /pedido/tipoCambio` + `GET /existencia/promociones`.
3. `getProductVolumetryAndBarcodes(codigoCt: string): Promise<{ weightKg: number; lengthCm: number; heightCm: number; widthCm: number; upc: string | null; ean: string | null }>`
   * Llama `GET /paqueteria/volumetria/:codigo` y normaliza `UPC`/`EAN` a string (preservando ceros si aplica o validando longitud).
4. `getLiveOfferByWarehouse(codigoCt: string, almacenCode: string): Promise<LiveCtOffer>`
   * Llama `GET /existencia/detalle/:codigo/:almacen`, convierte a `MoneyCents` y expone `codigoSAT`.
5. `selectOptimalCtWarehouse(items: Array<{ codigoCt: string; qty: number }>, customerZip: string): Promise<CtWarehousePlan[]>`
   * Consulta `GET /existencia/:codigo` por cada SKU; prioriza consolidar en 1 solo almacén cercano al código postal destino para minimizar guías.
6. `requestCtOrder(cmd: { idPedido: number; almacen: string; cfdi: string; envio: CtEnvioPayload[]; producto: CtProductoPayload[] }): Promise<{ folio: string; tipoDeCambio: number; estatus: string }>`
   * Ejecuta `POST /pedido`, valida que `respuestaCT.errores.length === 0` y persiste `folio` (`pedidoWeb`).
7. `confirmCtOrder(folio: string): Promise<{ okCode: string; okReference: string }>`
   * Ejecuta `POST /pedido/confirmar` y valida `okCode === "2000"`.
8. `attachShippingGuidesToCtOrder(folio: string, guias: CtGuiaPayload[]): Promise<{ okCode: string; okReference: string }>`
   * Ejecuta `POST /pedido/guias` tras generar la etiqueta de paquetería.
9. `pollCtOrderStatusAndInvoiceUuid(folio: string): Promise<{ status: string; folio: string; cfdiUuid: string | null }>`
   * Ejecuta `GET /pedido/estatus/:folio`.
10. `fetchSerialNumbersByInvoice(factura: string): Promise<Array<{ codigoCt: string; cantidad: number; series: string[] }>>`
    * Ejecuta `GET /serie/detalle/:factura` y alimenta `item_serial_numbers` en Postgres.

### Esquema Zod Completo Listo para Copiar (`ct.schemas.ts`)

```ts
import { z } from 'zod';

const CoercedString = z.union([z.string(), z.number().transform(String)]);

export const CtErrorResponseSchema = z.object({
  errorCode: z.string(),
  errorMessage: z.string(),
  errorReference: z.string(),
});

export const CtOkResponseSchema = z.object({
  okCode: z.string(),
  okMessage: z.string(),
  okReference: z.string(),
});

export const CtTokenResponseSchema = z.object({
  token: z.string().min(1),
  time: z.string(),
});

export const CtCurrencySchema = z.enum(['USD', 'MXN']);

// Estructura de promocion en /existencia/promociones y /existencia/promociones/:codigo
export const CtCatalogPromoWindowSchema = z.object({
  precio: z.number(),
  vigente: z.object({
    ini: z.string(),
    fin: z.string(),
  }),
});

export const CtCatalogWarehouseEntrySchema = z
  .object({
    promocion: CtCatalogPromoWindowSchema.optional(),
  })
  .catchall(z.union([z.number().int(), z.unknown()]));

export const CtCatalogPromoItemSchema = z.object({
  codigo: z.string(),
  precio: z.number(),
  moneda: CtCurrencySchema,
  almacenes: z.array(CtCatalogWarehouseEntrySchema),
});

export const CtStockByWarehouseMapSchema = z.record(
  z.string(),
  z.object({ existencia: z.number().int() }),
);

export const CtSingleWarehouseStockSchema = z.array(
  z.object({
    almacen: z.string(),
    existencia: z.number().int(),
  }),
);

// Estructura de promocion en /existencia/detalle/:codigo/:almacen
export const CtDetailPromoSchema = z.object({
  almacen: z.string(),
  codigoArticulo: z.string(),
  articulo: z.string(),
  fechaInicio: z.string(),
  fechaFin: z.string(),
  descuentoPrecio: z.number(),
  descuentoPorcentaje: z.number(),
});

export const CtWarehouseDetailItemSchema = z.object({
  precio: z.number(),
  moneda: CtCurrencySchema,
  tipoCambio: z.number().positive(),
  existencia: z.number().int(),
  promocion: z.union([CtDetailPromoSchema, z.object({}).strict()]).optional(),
  codigoSAT: CoercedString,
});

export const CtTotalStockSchema = z.object({
  existencia_total: z.number().int(),
});

export const CtVolumetrySchema = z.object({
  peso: z.number().nonnegative(),
  largo: z.number().nonnegative(),
  alto: z.number().nonnegative(),
  ancho: z.number().nonnegative(),
  UPC: CoercedString.optional().nullable(),
  EAN: CoercedString.optional().nullable(),
});

export const CtExchangeRateSchema = z.object({
  tipoCambio: z.number().positive(),
});

export const CtEnvioSchema = z.object({
  nombre: z.string().min(1),
  direccion: z.string().min(1),
  entreCalles: z.string(),
  noExterior: z.string().min(1),
  noInterior: z.string().optional().default(''),
  colonia: z.string().min(1),
  estado: z.string().min(1),
  ciudad: z.string().min(1),
  codigoPostal: z.union([z.number().int(), z.string().min(5).max(5)]),
  telefono: z.union([z.number().int(), z.string().min(10)]),
});

export const CtPedidoProductoSchema = z.object({
  cantidad: z.number().int().positive(),
  clave: z.string().min(1),
  precio: z.number().positive(),
  moneda: CtCurrencySchema,
});

export const CtSolicitarPedidoRequestSchema = z.object({
  idPedido: z.number().int().positive(),
  almacen: z.string().min(1),
  tipoPago: z.string().default('99'),
  cfdi: z.string().default('G01'),
  envio: z.array(CtEnvioSchema).min(1),
  producto: z.array(CtPedidoProductoSchema).min(1),
});

export const CtRespuestaCtSchema = z.object({
  pedidoWeb: z.string(),
  tipoDeCambio: z.number(),
  estatus: z.string(),
  errores: z.array(z.unknown()),
});

export const CtPedidoRecordSchema = z.object({
  idPedido: z.number().int(),
  almacen: z.string(),
  tipoPago: z.string(),
  envio: z.array(CtEnvioSchema),
  producto: z.array(CtPedidoProductoSchema),
  respuestaCT: CtRespuestaCtSchema,
});

export const CtGuiaItemSchema = z.object({
  guia: z.string().min(1),
  paqueteria: z.string().min(1),
  archivo: z.string().min(1),
});

export const CtEnviarGuiasRequestSchema = z.object({
  folio: z.string().min(1),
  guias: z.array(CtGuiaItemSchema).min(1),
});

export const CtOrderStatusItemSchema = z.object({
  status: z.string(),
  folio: z.string(),
  uuid: z.string(),
});

export const CtSerialInvoiceItemSchema = z.object({
  articulo: z.string(),
  cantidad: z.number().int(),
  series: z.array(CoercedString),
});

export type CtEnvioPayload = z.infer<typeof CtEnvioSchema>;
export type CtProductoPayload = z.infer<typeof CtPedidoProductoSchema>;
export type CtGuiaPayload = z.infer<typeof CtGuiaItemSchema>;
```

---

## 5. Checklist de Pruebas Obligatorias en Sandbox (`http://sandbox.ctonline.mx`)

Con la documentación 100% expandida, estos son los **6 puntos empíricos** que el Equipo 2 debe verificar con una llamada real en Sandbox antes de pasar a producción:

1. **Códigos postales que empiezan con `0` (ej. CDMX `06600`):** Confirmar si `POST /pedido` acepta `"codigoPostal": "06600"` como string o exige número entero (y cómo maneja el cero inicial).
2. **Formato de `archivo` en `POST /pedido/guias`:** Confirmar si CT espera el PDF de la guía en **Base64 puro** (`JVBERi0x...`), URL pública o `data:application/pdf;base64,...`.
3. **Catálogo de nombres aceptados en `paqueteria`:** Confirmar los strings exactos permitidos por CT (ej. `"estafeta"`, `"fedex"`, `"dhl"`, `"paquetexpress"`).
4. **Regla de promociones en `/existencia/detalle`:** Confirmar si cuando no hay promoción `promocion` llega como `{}` vacío o `null`, y qué campo manda cuando `descuentoPorcentaje > 0` vs `descuentoPrecio > 0`.
5. **TTL real del Token JWT (`POST /cliente/token`):** Medir la duración exacta del JWT para configurar la expiración preventiva en `CtTokenProvider` (por ejemplo renovar 30 min antes de expirar).
6. **Flujo completo con errores de negocio (`respuestaCT.errores`):** Probar en Sandbox un pedido con clave inválida o sin existencia para capturar la forma exacta de los elementos dentro de `respuestaCT.errores` y mapearlos a errores de dominio.
