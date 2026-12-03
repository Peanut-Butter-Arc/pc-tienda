import { z } from 'zod';

const CoercedString = z.union([z.string(), z.number()]).transform((v) => String(v));

export const CtErrorResponseSchema = z.object({
  errorCode: z.string(),
  errorMessage: z.string(),
  errorReference: z.string(),
});
export type CtErrorResponse = z.infer<typeof CtErrorResponseSchema>;

export const CtOkResponseSchema = z.object({
  okCode: z.string(),
  okMessage: z.string(),
  okReference: z.string(),
});
export type CtOkResponse = z.infer<typeof CtOkResponseSchema>;

export const CtTokenResponseSchema = z.object({
  token: z.string().min(1),
  time: z.string(),
});
export type CtTokenResponse = z.infer<typeof CtTokenResponseSchema>;

export const CtCurrencySchema = z.enum(['USD', 'MXN']);
export type CtCurrency = z.infer<typeof CtCurrencySchema>;

// Estructura de promocion en /existencia/promociones y /existencia/promociones/:codigo
export const CtCatalogPromoWindowSchema = z
  .object({
    precio: z.coerce.number().optional().nullable(),
    porciento: z.coerce.number().optional().nullable(),
    vigente: z.object({
      ini: z.string(),
      fin: z.string(),
    }),
  })
  .refine((p) => p.precio != null || p.porciento != null, {
    message: 'Promoción CT debe incluir precio o porciento',
  });
export type CtCatalogPromoWindow = z.infer<typeof CtCatalogPromoWindowSchema>;

export const CtCatalogWarehouseEntrySchema = z
  .object({
    promocion: z.union([CtCatalogPromoWindowSchema, z.array(z.unknown()), z.null()]).optional(),
  })
  .catchall(z.union([z.number().int(), z.unknown()]));

export const CtCatalogPromoItemSchema = z.object({
  codigo: z.string(),
  precio: z.coerce.number(),
  moneda: CtCurrencySchema,
  almacenes: z.array(CtCatalogWarehouseEntrySchema),
});
export type CtCatalogPromoItem = z.infer<typeof CtCatalogPromoItemSchema>;

export const CtCatalogPromotionsResponseSchema = z.array(CtCatalogPromoItemSchema);

export const CtStockByWarehouseMapSchema = z.record(
  z.string(),
  z.object({ existencia: z.number().int() }),
);
export type CtStockByWarehouseMap = z.infer<typeof CtStockByWarehouseMapSchema>;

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
  cantidad: z.coerce.number().nullable().optional(),
  descuentoPrecio: z.coerce.number().nullable().optional(),
  descuentoPorcentaje: z.coerce.number().nullable().optional(),
});
export type CtDetailPromo = z.infer<typeof CtDetailPromoSchema>;

export const CtWarehouseDetailItemSchema = z.object({
  precio: z.coerce.number(),
  moneda: CtCurrencySchema,
  tipoCambio: z.coerce.number().positive(),
  existencia: z.coerce.number().int(),
  promocion: z
    .union([
      CtDetailPromoSchema,
      z.array(z.unknown()),
      z.record(z.string(), z.unknown()),
      z.boolean(),
    ])
    .nullable()
    .optional(),
  codigoSAT: CoercedString.optional()
    .nullable()
    .transform((v) => v ?? ''),
});
export type CtWarehouseDetailItem = z.infer<typeof CtWarehouseDetailItemSchema>;

export const CtWarehouseDetailResponseSchema = z
  .union([CtWarehouseDetailItemSchema, z.array(CtWarehouseDetailItemSchema)])
  .transform((value) => (Array.isArray(value) ? value : [value]));

export const CtTotalStockSchema = z.object({
  existencia_total: z.number().int(),
});

export const CtVolumetrySchema = z.object({
  peso: z.coerce.number().nonnegative(),
  largo: z.coerce.number().nonnegative(),
  alto: z.coerce.number().nonnegative(),
  ancho: z.coerce.number().nonnegative(),
  UPC: CoercedString.optional().nullable(),
  EAN: CoercedString.optional().nullable(),
});
export const CtVolumetryResponseSchema = z
  .union([CtVolumetrySchema, z.array(CtVolumetrySchema)])
  .transform((value) => {
    if (Array.isArray(value)) {
      return value[0] ?? null;
    }
    return value;
  });
export type CtVolumetryResponse = z.infer<typeof CtVolumetrySchema>;

export const CtExchangeRateSchema = z.object({
  tipoCambio: z.coerce.number().positive(),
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
export type CtPedidoRecord = z.infer<typeof CtPedidoRecordSchema>;

export const CtPedidoListResponseSchema = z.array(CtPedidoRecordSchema);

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
export const CtOrderStatusResponseSchema = z.array(CtOrderStatusItemSchema);

export const CtSerialInvoiceItemSchema = z.object({
  articulo: z.string(),
  cantidad: z.number().int(),
  series: z.array(CoercedString),
});
export const CtSerialInvoiceResponseSchema = z.array(CtSerialInvoiceItemSchema);

export type CtEnvioPayload = z.infer<typeof CtEnvioSchema>;
export type CtProductoPayload = z.infer<typeof CtPedidoProductoSchema>;
export type CtGuiaPayload = z.infer<typeof CtGuiaItemSchema>;

export interface ParsedCtWarehouseStock {
  warehouseCode: string;
  stock: number;
  promoPriceDecimal: number | null;
  promoValidFrom: string | undefined;
  promoValidTo: string | undefined;
}

/**
 * Extrae claves dinámicas de almacén (ej. "14A": 2, "46A": 2) separándolas de "promocion".
 */
export function parseCtCatalogWarehouses(item: CtCatalogPromoItem): ParsedCtWarehouseStock[] {
  const result: ParsedCtWarehouseStock[] = [];
  for (const entry of item.almacenes) {
    const rawPromo = entry.promocion;
    const promo =
      rawPromo && !Array.isArray(rawPromo) && typeof rawPromo === 'object' ? rawPromo : undefined;
    let promoPriceDecimal: number | null = null;
    if (promo) {
      if (promo.precio !== null && promo.precio !== undefined && promo.precio > 0) {
        promoPriceDecimal = promo.precio;
      } else if (
        promo.porciento !== null &&
        promo.porciento !== undefined &&
        promo.porciento > 0 &&
        promo.porciento < 100
      ) {
        promoPriceDecimal = Number((item.precio * (1 - promo.porciento / 100)).toFixed(2));
      }
    }

    for (const [key, value] of Object.entries(entry)) {
      if (key === 'promocion') continue;
      const parsedStock =
        typeof value === 'number' && Number.isInteger(value)
          ? value
          : typeof value === 'string' && /^\d+$/.test(value.trim())
            ? Number.parseInt(value.trim(), 10)
            : null;
      if (parsedStock !== null) {
        result.push({
          warehouseCode: key,
          stock: Math.max(0, parsedStock),
          promoPriceDecimal,
          promoValidFrom: promo?.vigente.ini,
          promoValidTo: promo?.vigente.fin,
        });
      }
    }
  }
  return result;
}

export function isCtDetailPromoObject(
  promo: CtWarehouseDetailItem['promocion'],
): promo is CtDetailPromo {
  return Boolean(promo && typeof promo === 'object' && 'codigoArticulo' in promo);
}
