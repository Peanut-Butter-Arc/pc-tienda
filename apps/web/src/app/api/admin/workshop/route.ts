import { NextResponse } from 'next/server';
import { z } from 'zod';
import { bffClient } from '@/lib/bff-client';
import {
  QaStressTestInputSchema,
  RegisterSerialsInputSchema,
  RepairQuoteLineTypeSchema,
  RepairStatusSchema,
  RmaStatusSchema,
} from '@/lib/contracts';
import { getRequestCorrelationId, getRequestSession, jsonErrorResponse } from '@/lib/http';

const WorkshopActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('CHECK_IN'),
    ticketId: z.string().min(1),
    photosCount: z.number().int().min(0).max(12),
    serials: z.array(z.string()).default([]),
    technicianName: z.string().min(2),
    uploadedMedia: z
      .array(
        z.object({
          label: z.string().min(1),
          storagePath: z.string().min(1),
          sha256Hash: z.string().min(16),
        }),
      )
      .optional(),
  }),
  z.object({
    action: z.literal('CREATE_QUOTE'),
    ticketId: z.string().min(1),
    lines: z
      .array(
        z.object({
          lineType: RepairQuoteLineTypeSchema,
          description: z.string().min(3),
          productId: z.string().nullable().optional(),
          unitPriceCents: z.number().int().positive(),
        }),
      )
      .min(1),
  }),
  z.object({
    action: z.literal('ADVANCE_STATUS'),
    ticketId: z.string().min(1),
    nextStatus: RepairStatusSchema,
    note: z.string().default(''),
    qaNotes: z.string().optional(),
  }),
  z.object({
    action: z.literal('QA_STRESS_TEST'),
    ticketId: z.string().min(1),
    qa: QaStressTestInputSchema,
  }),
  z.object({
    action: z.literal('SETTLE_PAYMENT'),
    ticketId: z.string().min(1),
  }),
  z.object({
    action: z.literal('DELIVER_DEVICE'),
    ticketId: z.string().min(1),
    deliverySignatureHash: z.string().min(8),
  }),
  z.object({
    action: z.literal('REGISTER_SERIALS'),
    input: RegisterSerialsInputSchema,
  }),
  z.object({
    action: z.literal('ADVANCE_RMA'),
    rmaId: z.string().min(1),
    nextStatus: RmaStatusSchema,
    resolutionNotes: z.string().optional(),
  }),
]);

export async function GET() {
  const correlationId = await getRequestCorrelationId();
  try {
    const staff = bffClient.security.requireStaffWithMFA(await getRequestSession(), [
      'admin',
      'technician',
    ]);
    const [tickets, rmaClaims, fulfillmentItems] = await Promise.all([
      bffClient.repair.listTickets(staff),
      bffClient.repair.listRmaClaims(staff),
      bffClient.admin.listWorkshopFulfillmentItems(),
    ]);
    const otpByTicket: Record<string, string | null> = {};
    await Promise.all(
      tickets.map(async (t) => {
        otpByTicket[t.id] = await bffClient.admin.getRepairOtpDebug(t.id);
      }),
    );
    return NextResponse.json({ tickets, otpByTicket, rmaClaims, fulfillmentItems, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}

export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId();
  try {
    const staff = bffClient.security.requireStaffWithMFA(await getRequestSession(), [
      'admin',
      'technician',
    ]);
    const body = await req.json();
    const parsed = WorkshopActionSchema.parse(body);

    if (parsed.action === 'CHECK_IN') {
      const ticket = await bffClient.admin.checkInRepairDevice(parsed, staff, correlationId);
      return NextResponse.json({ ticket, correlationId });
    }

    if (parsed.action === 'CREATE_QUOTE') {
      const result = await bffClient.admin.createRepairQuote(parsed, staff, correlationId);
      return NextResponse.json({ ...result, correlationId });
    }

    if (parsed.action === 'QA_STRESS_TEST') {
      const ticket = await bffClient.admin.recordRepairQaStressTest(
        { ticketId: parsed.ticketId, qa: parsed.qa },
        staff,
        correlationId,
      );
      return NextResponse.json({ ticket, correlationId });
    }

    if (parsed.action === 'SETTLE_PAYMENT') {
      const ticket = await bffClient.admin.settleRepairPayment(
        parsed.ticketId,
        staff,
        correlationId,
      );
      return NextResponse.json({ ticket, correlationId });
    }

    if (parsed.action === 'DELIVER_DEVICE') {
      const ticket = await bffClient.admin.deliverRepairDevice(
        {
          ticketId: parsed.ticketId,
          deliverySignatureHash: parsed.deliverySignatureHash,
        },
        staff,
        correlationId,
      );
      return NextResponse.json({ ticket, correlationId });
    }

    if (parsed.action === 'REGISTER_SERIALS') {
      const result = await bffClient.admin.registerDispatchedSerials(
        parsed.input,
        staff,
        correlationId,
      );
      return NextResponse.json({ ...result, correlationId });
    }

    if (parsed.action === 'ADVANCE_RMA') {
      const rmaClaim = await bffClient.admin.advanceRmaClaim(
        {
          rmaId: parsed.rmaId,
          nextStatus: parsed.nextStatus,
          resolutionNotes: parsed.resolutionNotes,
        },
        staff,
        correlationId,
      );
      return NextResponse.json({ rmaClaim, correlationId });
    }

    const ticket = await bffClient.admin.advanceRepairTicket(parsed, staff, correlationId);
    return NextResponse.json({ ticket, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
