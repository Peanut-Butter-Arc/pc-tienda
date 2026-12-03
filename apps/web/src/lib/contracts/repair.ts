import { z } from 'zod';
import { CurrencyISOSchema, MoneyCentsSchema } from './money';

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

export const RepairQuoteLineTypeSchema = z.enum(['PART_LOCAL', 'PART_DROPSHIP', 'LABOR']);
export type RepairQuoteLineType = z.infer<typeof RepairQuoteLineTypeSchema>;

export const RepairQuoteLineDTOSchema = z.object({
  id: z.string(),
  lineType: RepairQuoteLineTypeSchema,
  description: z.string(),
  productId: z.string().nullable(),
  supplierSku: z.string().nullable().optional(),
  quantity: z.number().int().positive(),
  unitPriceCents: MoneyCentsSchema,
  taxCents: MoneyCentsSchema,
  lineTotalCents: MoneyCentsSchema,
  warrantyDays: z.number().int().nonnegative(),
});
export type RepairQuoteLineDTO = z.infer<typeof RepairQuoteLineDTOSchema>;

export const RepairQuoteDTOSchema = z.object({
  id: z.string(),
  version: z.number().int().positive(),
  status: z.enum(['PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'SUPERSEDED']),
  lines: z.array(RepairQuoteLineDTOSchema),
  partsSubtotalCents: MoneyCentsSchema,
  partsLocalSubtotalCents: MoneyCentsSchema.optional(),
  partsDropshipSubtotalCents: MoneyCentsSchema.optional(),
  laborSubtotalCents: MoneyCentsSchema,
  taxTotalCents: MoneyCentsSchema,
  totalCents: MoneyCentsSchema,
  currency: CurrencyISOSchema,
  createdByTechnician: z.string(),
  approvedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type RepairQuoteDTO = z.infer<typeof RepairQuoteDTOSchema>;

export const RepairIntakeMediaSchema = z.object({
  id: z.string(),
  label: z.string(),
  storagePath: z.string().optional(),
  capturedAt: z.string(),
  sha256Hash: z.string(),
  previewTone: z.enum(['slate', 'blue', 'amber', 'emerald']),
});
export type RepairIntakeMedia = z.infer<typeof RepairIntakeMediaSchema>;

export const QaStressTestInputSchema = z.object({
  maxCpuTempCelsius: z.number().positive(),
  maxGpuTempCelsius: z.number().positive().optional(),
  voltageRailsStable: z.boolean(),
  stressTestMinutes: z.number().int().min(15),
  passed: z.boolean(),
  notes: z.string().optional(),
});
export type QaStressTestInput = z.infer<typeof QaStressTestInputSchema>;

export const RepairTicketDTOSchema = z.object({
  id: z.string(),
  trackingCode: z.string(),
  customerId: z.string(),
  customerAlias: z.string(),
  deviceType: RepairDeviceTypeSchema,
  deviceModel: z.string(),
  reportedIssue: z.string(),
  capturedSerials: z.array(z.string()),
  intakeChecklist: z.array(
    z.object({
      item: z.string(),
      passed: z.boolean(),
    }),
  ),
  intakeMedia: z.array(RepairIntakeMediaSchema),
  status: RepairStatusSchema,
  assignedTechnician: z.string().nullable(),
  linkedFulfillmentOrderId: z.string().nullable(),
  approvedQuoteId: z.string().nullable().optional(),
  approvedQuoteVersion: z.number().int().positive().nullable().optional(),
  paymentSettled: z.boolean().optional(),
  deliverySignatureHash: z.string().nullable().optional(),
  qaResult: QaStressTestInputSchema.extend({ technicianId: z.string() }).nullable().optional(),
  quotes: z.array(RepairQuoteDTOSchema),
  qaNotes: z.string().nullable(),
  timeline: z.array(
    z.object({
      status: RepairStatusSchema,
      note: z.string(),
      at: z.string(),
      actorRole: z.string(),
    }),
  ),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type RepairTicketDTO = z.infer<typeof RepairTicketDTOSchema>;

export const CreateRepairAppointmentSchema = z.object({
  deviceType: RepairDeviceTypeSchema,
  deviceModel: z.string().min(3, 'Especifica modelo o características del equipo'),
  reportedIssue: z.string().min(8, 'Describe el síntoma o falla'),
  capturedSerials: z.array(z.string().min(3)).default([]),
});
export type CreateRepairAppointmentInput = z.infer<typeof CreateRepairAppointmentSchema>;

export const ApproveRepairQuoteRequestSchema = z.object({
  quoteId: z.string().min(1),
  otpCode: z.string().regex(/^\d{6}$/, 'El código OTP debe tener 6 dígitos'),
  decision: z.enum(['APPROVE', 'REJECT']).default('APPROVE'),
});
export type ApproveRepairQuoteRequest = z.infer<typeof ApproveRepairQuoteRequestSchema>;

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

export const OpenRmaClaimRequestSchema = z
  .object({
    fulfillmentItemId: z.string().min(1).nullable().default(null),
    repairTicketId: z.string().min(1).nullable().default(null),
    serialNumber: z.string().min(3, 'R-REP-03: El número de serie es obligatorio para abrir RMA'),
    claimScope: RmaClaimScopeSchema,
    reason: z.string().min(5, 'Describe el motivo técnico de la garantía'),
  })
  .refine((data) => data.fulfillmentItemId !== null || data.repairTicketId !== null, {
    message: 'El reclamo RMA debe vincularse a un ítem despachado o ticket de reparación',
  });
export type OpenRmaClaimRequest = z.infer<typeof OpenRmaClaimRequestSchema>;

export const RmaClaimDTOSchema = z.object({
  id: z.string(),
  fulfillmentItemId: z.string().nullable(),
  repairTicketId: z.string().nullable(),
  serialNumber: z.string().min(3),
  claimScope: RmaClaimScopeSchema,
  resolutionChannel: z.enum(['DROPSHIP_SUPPLIER', 'LOCAL_WORKSHOP']).optional(),
  reason: z.string().min(5),
  status: RmaStatusSchema,
  supplierRmaRef: z.string().nullable().optional(),
  returnCarrier: z.string().nullable().optional(),
  returnTrackingNumber: z.string().nullable().optional(),
  instructions: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string().optional(),
});
export type RmaClaimDTO = z.infer<typeof RmaClaimDTOSchema>;

export const RegisterSerialsInputSchema = z.object({
  fulfillmentItemId: z.string().min(1),
  serialNumbers: z.array(z.string().min(3)).min(1),
  repairTicketId: z.string().nullable().optional(),
  masterProductId: z.string().nullable().optional(),
  sourceType: z.enum(['LOCAL', 'DROPSHIP', 'WORKSHOP_INSTALLED']).default('LOCAL'),
  warrantyDays: z.number().int().nonnegative().default(365),
});
export type RegisterSerialsInput = z.infer<typeof RegisterSerialsInputSchema>;
