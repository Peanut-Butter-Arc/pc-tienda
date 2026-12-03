import { z } from 'zod';
import {
  ApproveRepairQuoteInputSchema,
  DispatchedSerialRecordSchema,
  DispatchedSerialSourceTypeSchema,
  PcSpecsDTOSchema,
  ProductCategorySchema,
  QaStressTestResultSchema,
  RepairDeviceTypeSchema,
  RepairIntakeChecklistItemSchema,
  RepairIntakeInputSchema,
  RepairIntakeMediaSchema,
  RepairQuoteDTOSchema as BaseRepairQuoteDTOSchema,
  RepairQuoteLineDTOSchema,
  RepairQuoteLineInputSchema,
  RepairQuoteLineTypeSchema,
  RepairQuoteStatusSchema,
  RepairStatusSchema,
  RepairTicketDTOSchema as BaseRepairTicketDTOSchema,
  RmaClaimDTOSchema,
  RmaClaimInputSchema,
  RmaClaimScopeSchema,
  RmaResolutionChannelSchema,
  RmaStatusSchema,
  WorkshopAssemblyJobDTOSchema,
  WorkshopAssemblyStatusSchema,
  type ApproveRepairQuoteInput,
  type DispatchedSerialRecord,
  type DispatchedSerialSourceType,
  type PcBuildComponentInput,
  type QaStressTestResult,
  type RepairDeviceType,
  type RepairIntakeChecklistItem,
  type RepairIntakeInput,
  type RepairIntakeMedia,
  type RepairQuoteLineDTO,
  type RepairQuoteLineInput,
  type RepairQuoteLineType,
  type RepairQuoteStatus,
  type RepairStatus,
  type RmaClaimInput,
  type RmaClaimScope,
  type RmaResolutionChannel,
  type RmaStatus,
  type WorkshopAssemblyJobDTO,
  type WorkshopAssemblyStatus,
} from '@repo/contracts';
import { MoneyCentsSchema } from './errors-and-money.js';

export {
  ApproveRepairQuoteInputSchema,
  DispatchedSerialRecordSchema,
  DispatchedSerialSourceTypeSchema,
  PcSpecsDTOSchema,
  ProductCategorySchema,
  QaStressTestResultSchema,
  RepairDeviceTypeSchema,
  RepairIntakeChecklistItemSchema,
  RepairIntakeInputSchema,
  RepairIntakeMediaSchema,
  RepairQuoteLineDTOSchema,
  RepairQuoteLineInputSchema,
  RepairQuoteLineTypeSchema,
  RepairQuoteStatusSchema,
  RepairStatusSchema,
  RmaClaimDTOSchema,
  RmaClaimInputSchema,
  RmaClaimScopeSchema,
  RmaResolutionChannelSchema,
  RmaStatusSchema,
  WorkshopAssemblyJobDTOSchema,
  WorkshopAssemblyStatusSchema,
  type ApproveRepairQuoteInput,
  type DispatchedSerialRecord,
  type DispatchedSerialSourceType,
  type PcBuildComponentInput,
  type QaStressTestResult,
  type RepairDeviceType,
  type RepairIntakeChecklistItem,
  type RepairIntakeInput,
  type RepairIntakeMedia,
  type RepairQuoteLineDTO,
  type RepairQuoteLineInput,
  type RepairQuoteLineType,
  type RepairQuoteStatus,
  type RepairStatus,
  type RmaClaimInput,
  type RmaClaimScope,
  type RmaResolutionChannel,
  type RmaStatus,
  type WorkshopAssemblyJobDTO,
  type WorkshopAssemblyStatus,
};

/**
 * Extiende RepairQuoteDTO con los subtotales desglosados obligatorios de Módulo 7 (R-REP-04)
 * manteniendo 100% compatibilidad con @repo/contracts.
 */
export const RepairQuoteDTOSchema = BaseRepairQuoteDTOSchema.extend({
  partsLocalSubtotalCents: MoneyCentsSchema,
  partsDropshipSubtotalCents: MoneyCentsSchema,
  laborSubtotalCents: MoneyCentsSchema,
});
export type RepairQuoteDTO = z.infer<typeof RepairQuoteDTOSchema>;

export const RepairTicketDTOSchema = BaseRepairTicketDTOSchema.extend({
  checklist: z.array(RepairIntakeChecklistItemSchema),
  approvedQuoteId: z.string().nullable(),
  approvedQuoteVersion: z.number().int().positive().nullable(),
  paymentSettled: z.boolean(),
  deliverySignatureHash: z.string().nullable(),
  qaResult: QaStressTestResultSchema.nullable().optional(),
  quotes: z.array(RepairQuoteDTOSchema),
});
export type RepairTicketDTO = z.infer<typeof RepairTicketDTOSchema>;

export const RmaCaseDTOSchema = RmaClaimDTOSchema.extend({
  resolutionChannel: RmaResolutionChannelSchema,
  returnCarrier: z.string().nullable(),
  returnTrackingNumber: z.string().nullable(),
  instructions: z.string(),
});
export type RmaCaseDTO = z.infer<typeof RmaCaseDTOSchema>;

export interface QuoteApprovalResult {
  ticketId: string;
  quoteId: string;
  quoteVersion: number;
  decision: 'APPROVE' | 'REJECT';
  newTicketStatus: RepairStatus;
  linkedFulfillmentOrderId: string | null;
  requiresDropshipParts: boolean;
  approvedAtIso: string | null;
}

export const CreateWebAppointmentInputSchema = z.object({
  customerId: z.string().min(1),
  deviceType: RepairDeviceTypeSchema,
  deviceModel: z.string().min(2),
  reportedIssue: z.string().min(5),
  capturedSerials: z.array(z.string().min(3)).default([]),
  correlationId: z.string().optional(),
});
export type CreateWebAppointmentInput = z.infer<typeof CreateWebAppointmentInputSchema>;

export interface AssemblyComponentSpec {
  productId: string;
  name: string;
  category: 'CPU' | 'MOTHERBOARD' | 'RAM' | 'GPU' | 'PSU' | 'CASE' | 'COOLER' | 'STORAGE';
  socket?: string | undefined;
  ramType?: 'DDR4' | 'DDR5' | undefined;
  ramSlots?: number | undefined;
  ramModulesCount?: number | undefined;
  formFactor?: 'ATX' | 'MICRO_ATX' | 'MINI_ITX' | 'E_ATX' | undefined;
  supportedFormFactors?: Array<'ATX' | 'MICRO_ATX' | 'MINI_ITX' | 'E_ATX'> | undefined;
  tdpWatts?: number | undefined;
  gpuLengthMm?: number | undefined;
  maxGpuLengthMm?: number | undefined;
  psuWattage?: number | undefined;
  coolerHeightMm?: number | undefined;
  maxCoolerHeightMm?: number | undefined;
}
