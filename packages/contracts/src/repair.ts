import { z } from 'zod';
import { MoneyCentsSchema, StorefrontCurrencySchema } from './money.js';

/**
 * Sección 3.2C: Máquina de estados del Taller de Reparaciones.
 */
export const RepairStatusSchema = z.enum([
  'INTAKE_DRAFT',
  'CHECKED_IN',
  'DIAGNOSING',
  'QUOTED_AWAITING_APPROVAL',
  'WAITING_PARTS',
  'REPAIR_IN_PROGRESS',
  'QA_STRESS_TESTING',
  'READY_FOR_PAYMENT_AND_PICKUP',
  'DELIVERED_UNDER_WARRANTY',
  'CANCELLED_RETURN_UNREPAIRED',
]);
export type RepairStatus = z.infer<typeof RepairStatusSchema>;

export const RepairDeviceTypeSchema = z.enum([
  'DESKTOP_PC',
  'LAPTOP',
  'GPU_COMPONENT',
  'WORKSTATION',
  'CUSTOM_PC_BUILD',
]);
export type RepairDeviceType = z.infer<typeof RepairDeviceTypeSchema>;

/**
 * R-REP-04: Separación contable y fiscal estricta entre pieza local, refacción dropshipping y mano de obra.
 */
export const RepairQuoteLineTypeSchema = z.enum(['PART_LOCAL', 'PART_DROPSHIP', 'LABOR']);
export type RepairQuoteLineType = z.infer<typeof RepairQuoteLineTypeSchema>;

export const RepairQuoteLineInputSchema = z.object({
  lineType: RepairQuoteLineTypeSchema,
  description: z.string().min(2),
  productId: z.string().min(1).nullable(),
  supplierSku: z.string().min(1).nullable().optional(),
  quantity: z.number().int().positive(),
  unitPriceCents: MoneyCentsSchema,
  taxBps: z.number().int().min(0).max(5000).optional(),
  warrantyDays: z.number().int().nonnegative(),
});
export type RepairQuoteLineInput = z.infer<typeof RepairQuoteLineInputSchema>;

export const RepairQuoteLineDTOSchema = RepairQuoteLineInputSchema.extend({
  id: z.string().min(1),
  taxIncludedCents: MoneyCentsSchema,
  lineTotalCents: MoneyCentsSchema,
});
export type RepairQuoteLineDTO = z.infer<typeof RepairQuoteLineDTOSchema>;

export const RepairQuoteStatusSchema = z.enum(['PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'SUPERSEDED']);
export type RepairQuoteStatus = z.infer<typeof RepairQuoteStatusSchema>;

export const RepairQuoteDTOSchema = z.object({
  id: z.string().min(1),
  ticketId: z.string().min(1),
  version: z.number().int().positive(),
  status: RepairQuoteStatusSchema,
  lines: z.array(RepairQuoteLineDTOSchema).min(1),
  partsSubtotalExTaxCents: MoneyCentsSchema,
  partsLocalSubtotalCents: MoneyCentsSchema.optional(),
  partsDropshipSubtotalCents: MoneyCentsSchema.optional(),
  laborSubtotalExTaxCents: MoneyCentsSchema,
  laborSubtotalCents: MoneyCentsSchema.optional(),
  taxIncludedTotalCents: MoneyCentsSchema,
  totalCents: MoneyCentsSchema,
  currency: StorefrontCurrencySchema,
  createdByTechnicianId: z.string().min(1),
  approvedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type RepairQuoteDTO = z.infer<typeof RepairQuoteDTOSchema>;

export const RepairIntakeMediaSchema = z.object({
  id: z.string().min(1),
  storagePath: z.string().min(1),
  label: z.string().min(1),
  sha256Hash: z.string().regex(/^[a-f0-9]{64}$/i, 'SHA-256 inválido'),
  capturedAt: z.string().datetime(),
});
export type RepairIntakeMedia = z.infer<typeof RepairIntakeMediaSchema>;

export const RepairIntakeChecklistItemSchema = z.object({
  item: z.string().min(1),
  passed: z.boolean(),
  notes: z.string().optional(),
});
export type RepairIntakeChecklistItem = z.infer<typeof RepairIntakeChecklistItemSchema>;

/**
 * R-REP-01: Ningún equipo pasa a CHECKED_IN sin al menos 2 fotografías con hash y checklist físico.
 */
export const RepairIntakeInputSchema = z.object({
  ticketId: z.string().min(1).optional(),
  customerId: z.string().min(1),
  deviceType: RepairDeviceTypeSchema,
  deviceModel: z.string().min(2),
  reportedIssue: z.string().min(5),
  capturedSerials: z.array(z.string().min(3)),
  checklist: z
    .array(RepairIntakeChecklistItemSchema)
    .min(1, 'El checklist físico de recepción es obligatorio'),
  photos: z
    .array(RepairIntakeMediaSchema)
    .min(2, 'R-REP-01: Se requieren al menos 2 fotografías de evidencia al ingresar equipo'),
  correlationId: z.string().optional(),
});
export type RepairIntakeInput = z.infer<typeof RepairIntakeInputSchema>;

export const QaStressTestResultSchema = z.object({
  maxCpuTempCelsius: z.number().positive(),
  maxGpuTempCelsius: z.number().positive().optional(),
  voltageRailsStable: z.boolean(),
  stressTestMinutes: z.number().int().min(15),
  passed: z.boolean(),
  technicianId: z.string().min(1),
  notes: z.string().optional(),
});
export type QaStressTestResult = z.infer<typeof QaStressTestResultSchema>;

export const RepairTicketDTOSchema = z.object({
  id: z.string().min(1),
  trackingCode: z.string().min(1),
  customerId: z.string().min(1),
  deviceType: RepairDeviceTypeSchema,
  deviceModel: z.string().min(1),
  reportedIssue: z.string().min(1),
  capturedSerials: z.array(z.string()),
  intakeMedia: z.array(RepairIntakeMediaSchema),
  checklist: z.array(RepairIntakeChecklistItemSchema).optional(),
  status: RepairStatusSchema,
  assignedTechnicianId: z.string().nullable(),
  linkedFulfillmentOrderId: z.string().nullable(),
  approvedQuoteId: z.string().nullable().optional(),
  approvedQuoteVersion: z.number().int().positive().nullable().optional(),
  paymentSettled: z.boolean().optional(),
  deliverySignatureHash: z.string().nullable().optional(),
  qaResult: QaStressTestResultSchema.nullable().optional(),
  quotes: z.array(RepairQuoteDTOSchema),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type RepairTicketDTO = z.infer<typeof RepairTicketDTOSchema>;

export const ApproveRepairQuoteInputSchema = z.object({
  ticketId: z.string().min(1),
  quoteId: z.string().min(1),
  otpCode: z.string().regex(/^\d{6}$/, 'El código OTP debe tener exactamente 6 dígitos'),
  decision: z.enum(['APPROVE', 'REJECT']).default('APPROVE'),
});
export type ApproveRepairQuoteInput = z.infer<typeof ApproveRepairQuoteInputSchema>;

export const RmaClaimScopeSchema = z.enum([
  'SUPPLIER_DOA',
  'MANUFACTURER_WARRANTY',
  'WORKSHOP_LABOR_WARRANTY',
]);
export type RmaClaimScope = z.infer<typeof RmaClaimScopeSchema>;

export const RmaStatusSchema = z.enum([
  'OPENED',
  'VALIDATING_SERIAL',
  'RETURN_LABEL_ISSUED',
  'IN_INSPECTION',
  'RESOLVED_REPLACEMENT',
  'RESOLVED_REFUND',
  'REJECTED',
]);
export type RmaStatus = z.infer<typeof RmaStatusSchema>;

export const DispatchedSerialSourceTypeSchema = z.enum(['LOCAL', 'DROPSHIP', 'WORKSHOP_INSTALLED']);
export type DispatchedSerialSourceType = z.infer<typeof DispatchedSerialSourceTypeSchema>;

export const DispatchedSerialRecordSchema = z.object({
  id: z.string().min(1),
  fulfillmentItemId: z.string().min(1).nullable(),
  repairTicketId: z.string().min(1).nullable(),
  masterProductId: z.string().min(1).nullable(),
  serialNumber: z.string().min(3),
  sourceType: DispatchedSerialSourceTypeSchema,
  supplierId: z.string().nullable(),
  supplierOrderId: z.string().nullable(),
  supplierSku: z.string().nullable(),
  warrantyExpiresAtIso: z.string().datetime().nullable(),
  registeredByStaffId: z.string().min(1),
  registeredAtIso: z.string().datetime(),
});
export type DispatchedSerialRecord = z.infer<typeof DispatchedSerialRecordSchema>;

export const RmaResolutionChannelSchema = z.enum(['DROPSHIP_SUPPLIER', 'LOCAL_WORKSHOP']);
export type RmaResolutionChannel = z.infer<typeof RmaResolutionChannelSchema>;

export const RmaClaimInputSchema = z
  .object({
    fulfillmentItemId: z.string().min(1).nullable(),
    repairTicketId: z.string().min(1).nullable(),
    serialNumber: z.string().min(3, 'R-REP-03: El número de serie es obligatorio para abrir RMA'),
    claimScope: RmaClaimScopeSchema,
    reason: z.string().min(5),
    correlationId: z.string().optional(),
  })
  .refine((data) => data.fulfillmentItemId !== null || data.repairTicketId !== null, {
    message: 'El reclamo RMA debe vincularse a un ítem despachado o ticket de reparación',
  });
export type RmaClaimInput = z.infer<typeof RmaClaimInputSchema>;

export const RmaClaimDTOSchema = z.object({
  id: z.string().min(1),
  fulfillmentItemId: z.string().nullable(),
  repairTicketId: z.string().nullable(),
  serialNumber: z.string().min(3),
  claimScope: RmaClaimScopeSchema,
  resolutionChannel: RmaResolutionChannelSchema.optional(),
  reason: z.string().min(5),
  status: RmaStatusSchema,
  supplierRmaRef: z.string().nullable(),
  returnCarrier: z.string().nullable().optional(),
  returnTrackingNumber: z.string().nullable().optional(),
  instructions: z.string().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type RmaClaimDTO = z.infer<typeof RmaClaimDTOSchema>;
export type RmaCaseDTO = RmaClaimDTO;

export const WorkshopAssemblyStatusSchema = z.enum([
  'QUEUED',
  'ASSEMBLING',
  'QA_STRESS_TESTING',
  'READY_FOR_PICKUP_OR_COURIER',
  'CANCELLED',
]);
export type WorkshopAssemblyStatus = z.infer<typeof WorkshopAssemblyStatusSchema>;

export const WorkshopAssemblyJobDTOSchema = z.object({
  id: z.string().min(1),
  fulfillmentOrderId: z.string().min(1),
  orderId: z.string().min(1),
  assignedTechnicianId: z.string().nullable(),
  status: WorkshopAssemblyStatusSchema,
  componentProductIds: z.array(z.string().min(1)).min(1),
  estimatedPeakWattage: z.number().int().nonnegative(),
  recommendedPsuWattage: z.number().int().nonnegative(),
  qaResult: QaStressTestResultSchema.nullable(),
  assembledSerials: z.array(z.string()),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type WorkshopAssemblyJobDTO = z.infer<typeof WorkshopAssemblyJobDTOSchema>;
