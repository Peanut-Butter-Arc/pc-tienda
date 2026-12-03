import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { createServiceWorkerClient } from '@repo/db';
import { bffClient } from '@/lib/bff-client';
import { DomainError } from '@/lib/contracts';
import {
  getRequestCorrelationId,
  getRequestSession,
  isSandboxEnabled,
  jsonErrorResponse,
} from '@/lib/http';

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const BUCKET_NAME = 'repair-intake-media';

function sanitizeFileSegment(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId(req);
  try {
    bffClient.security.requireStaffWithMFA(await getRequestSession(req), [
      'admin',
      'technician',
    ]);

    const formData = await req.formData();
    const ticketIdRaw = formData.get('ticketId');
    const ticketId = typeof ticketIdRaw === 'string' ? ticketIdRaw.trim() : '';
    if (!ticketId) {
      throw new DomainError('VALIDATION_ERROR', 'ticketId es obligatorio para subir evidencia.', 400);
    }

    const fileEntries = formData
      .getAll('file')
      .concat(formData.getAll('files'))
      .filter((entry): entry is File => entry instanceof File);

    if (fileEntries.length === 0) {
      throw new DomainError(
        'VALIDATION_ERROR',
        'Debes adjuntar al menos una fotografía (JPEG, PNG o WEBP).',
        400,
      );
    }

    const useSupabaseStorage =
      !isSandboxEnabled() &&
      Boolean(process.env.SUPABASE_URL?.trim()) &&
      Boolean(process.env.SUPABASE_SECRET_KEY?.trim());

    const storageClient = useSupabaseStorage
      ? createServiceWorkerClient({
          supabaseUrl: process.env.SUPABASE_URL?.trim() ?? '',
          secretKey: process.env.SUPABASE_SECRET_KEY?.trim() ?? '',
        })
      : null;

    const uploadedMedia: Array<{
      label: string;
      storagePath: string;
      sha256Hash: string;
      mimeType: string;
      sizeBytes: number;
    }> = [];

    for (const file of fileEntries) {
      if (!ALLOWED_MIME_TYPES.has(file.type)) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `Tipo de archivo no permitido (${file.type || 'desconocido'}). Solo JPEG, PNG o WEBP.`,
          400,
        );
      }
      if (file.size <= 0 || file.size > MAX_FILE_BYTES) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `El archivo ${file.name} excede el límite permitido de 8 MB o está vacío.`,
          400,
        );
      }

      const arrayBuffer = await file.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      const sha256Hash = crypto.createHash('sha256').update(buffer).digest('hex');
      const safeTicket = sanitizeFileSegment(ticketId) || 'ticket';
      const safeName = sanitizeFileSegment(file.name) || 'foto-ingreso.jpg';
      const objectPath = `tickets/${safeTicket}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeName}`;

      if (storageClient) {
        const { error } = await storageClient.storage
          .from(BUCKET_NAME)
          .upload(objectPath, buffer, {
            contentType: file.type,
            upsert: false,
          });
        if (error) {
          throw new DomainError(
            'SUPPLIER_UNAVAILABLE',
            `Error al subir evidencia a Supabase Storage (${BUCKET_NAME}): ${error.message}`,
            502,
          );
        }
      }

      uploadedMedia.push({
        label: file.name || `Evidencia ${uploadedMedia.length + 1}`,
        storagePath: useSupabaseStorage ? `${BUCKET_NAME}/${objectPath}` : `sandbox://${BUCKET_NAME}/${objectPath}`,
        sha256Hash,
        mimeType: file.type,
        sizeBytes: file.size,
      });
    }

    return NextResponse.json({
      uploadedMedia,
      bucket: BUCKET_NAME,
      storageMode: useSupabaseStorage ? 'supabase_storage' : 'sandbox_digest',
      correlationId,
    });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
