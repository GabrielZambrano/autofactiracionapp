import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { db, decrypt, encrypt } from './lib.js';

export async function storeArtifact(invoiceId: string, kind: 'AUTHORIZED_XML' | 'RIDE_PDF', content: Buffer) {
  const directory = path.resolve(config.STORAGE_PATH, invoiceId);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const sealed = encrypt(content);
  const stored = Buffer.concat([sealed.iv, sealed.encrypted]);
  const storageKey = path.join(invoiceId, `${kind.toLowerCase()}.enc`);
  await fs.writeFile(path.join(config.STORAGE_PATH, storageKey), stored, { mode: 0o600 });
  const data = { storageKey, sha256: crypto.createHash('sha256').update(content).digest('hex'), size: content.length };
  const existing = await db.artifact.findFirst({ where: { invoiceId, kind } });
  return existing ? db.artifact.update({ where: { id: existing.id }, data }) : db.artifact.create({ data: { invoiceId, kind, ...data } });
}

export async function readArtifact(storageKey: string) {
  const absolute = path.resolve(config.STORAGE_PATH, storageKey);
  const root = path.resolve(config.STORAGE_PATH) + path.sep;
  if (!absolute.startsWith(root)) throw new Error('Ruta de artefacto inválida');
  const stored = await fs.readFile(absolute);
  return decrypt(stored.subarray(12), stored.subarray(0, 12));
}
