import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db } from '../src/lib.js';
import { sendMobileAccessInvitation } from '../src/notifications.js';

const ruc = String(process.argv[2] || '').replace(/\D/g, '');
if (!/^\d{13}$/.test(ruc)) throw new Error('Indique un RUC empresarial de 13 dígitos');

const cooperative = await db.cooperative.findUniqueOrThrow({ where: { ruc } });
if (!cooperative.email) throw new Error('La empresa no tiene un correo registrado');

const email = `${ruc}@company.local`;
const account = await db.user.findUniqueOrThrow({ where: { email } });
const previous = {
  pendingPasswordHash: account.pendingPasswordHash,
  pendingPasswordExpiresAt: account.pendingPasswordExpiresAt,
  failedLogins: account.failedLogins,
  lockedUntil: account.lockedUntil,
};
const temporaryPassword = String(crypto.randomInt(10_000_000, 100_000_000));
const expiresAt = new Date(Date.now() + 24 * 60 * 60_000);

await db.user.update({
  where: { id: account.id },
  data: {
    pendingPasswordHash: await bcrypt.hash(temporaryPassword, 12),
    pendingPasswordExpiresAt: expiresAt,
    failedLogins: 0,
    lockedUntil: null,
  },
});

try {
  await sendMobileAccessInvitation({
    recipient: cooperative.email,
    legalName: cooperative.legalName,
    identifier: cooperative.ruc,
    temporaryPassword,
    expiresAt,
    accountType: 'COMPANY',
  });
  console.log(JSON.stringify({ deliveredTo: cooperative.email, expiresAt }));
} catch (error) {
  await db.user.update({ where: { id: account.id }, data: previous });
  throw error;
} finally {
  await db.$disconnect();
}
