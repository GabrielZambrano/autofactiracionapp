import crypto from 'node:crypto';
import { PrismaClient, Role } from '@prisma/client';
import type { FastifyRequest } from 'fastify';
import { config } from './config.js';

export const db = new PrismaClient();

export type AuthUser = { id: string; email: string; role: Role; driverId?: string | null };
export function userOf(req: FastifyRequest): AuthUser { return req.user as AuthUser; }

export async function allowedCooperatives(user: AuthUser): Promise<string[] | undefined> {
  if (user.role === 'ADMIN') return undefined;
  const rows = await db.cooperativeAssignment.findMany({ where: { userId: user.id }, select: { cooperativeId: true } });
  return rows.map((r) => r.cooperativeId);
}

export async function assertCooperativeAccess(user: AuthUser, cooperativeId: string) {
  const ids = await allowedCooperatives(user);
  if (ids && !ids.includes(cooperativeId)) throw Object.assign(new Error('Sin acceso a la cooperativa'), { statusCode: 403 });
}

export async function audit(actorId: string | undefined, action: string, entityType: string, entityId?: string, after?: unknown, reason?: string) {
  await db.auditLog.create({ data: { actorId, action, entityType, entityId, after: after as never, reason } });
}

function masterKey(): Buffer {
  const raw = config.MASTER_ENCRYPTION_KEY.replace(/^base64:/, '');
  return crypto.createHash('sha256').update(Buffer.from(raw, 'base64')).digest();
}
export function encrypt(value: Buffer): { encrypted: Buffer; iv: Buffer } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey(), iv);
  const body = Buffer.concat([cipher.update(value), cipher.final()]);
  return { encrypted: Buffer.concat([body, cipher.getAuthTag()]), iv };
}
export function decrypt(value: Uint8Array, iv: Uint8Array): Buffer {
  const bytes = Buffer.from(value);
  const body = bytes.subarray(0, -16);
  const tag = bytes.subarray(-16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey(), Buffer.from(iv));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

export function validEcuadorRuc(ruc: string): boolean {
  if (!/^\d{13}$/.test(ruc) || !ruc.endsWith('001')) return false;
  const province = Number(ruc.slice(0, 2));
  return province >= 1 && province <= 24;
}
