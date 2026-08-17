import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { notificationTransport, sender } from '../src/notification-settings.js';

const [ruc, recipient] = process.argv.slice(2);
if (!/^\d{10}(?:\d{3})?$/.test(ruc || '') || !/^\S+@\S+\.\S+$/.test(recipient || '')) {
  throw new Error('Uso: tsx scripts/provision-and-email-mobile-member.ts RUC_O_CEDULA CORREO');
}

const db = new PrismaClient();
const driver = await db.driver.findFirstOrThrow({ where: { deletedAt: null, ruc: ruc.length === 10 ? { startsWith: ruc } : ruc } });
const temporaryPassword = String(crypto.randomInt(10_000_000, 100_000_000));
const existing = await db.user.findFirst({ where: { driverId: driver.id } });
const values = { email: `${driver.ruc}@mobile.local`, passwordHash: await bcrypt.hash(temporaryPassword, 12), name: driver.legalName, role: 'MEMBER' as const, active: true };
const user = existing ? await db.user.update({ where: { id: existing.id }, data: values }) : await db.user.create({ data: { ...values, driverId: driver.id } });
await db.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });

const { settings, transport } = await notificationTransport();
if (!transport) throw new Error('El correo SMTP del sistema no está configurado');
await transport.sendMail({
  from: sender(settings), to: recipient, subject: '[AutoFact Socio] Acceso temporal a la aplicación',
  text: `Su acceso temporal a AutoFact Socio está listo.\n\nUsuario (RUC o cédula): ${driver.ruc}\nContraseña temporal: ${temporaryPassword}\n\nEsta no es su clave del SRI. No la comparta.`,
  html: `<div style="font-family:Arial,sans-serif;max-width:640px"><h2>AutoFact Socio</h2><p>Su acceso temporal a la aplicación está listo.</p><div style="padding:18px;background:#eef7fa;border-radius:10px"><b>Usuario (RUC o cédula)</b><br><code>${driver.ruc}</code><br><br><b>Contraseña temporal</b><br><code style="font-size:17px">${temporaryPassword}</code></div><p><b>Esta no es su clave del SRI.</b> No la comparta.</p></div>`,
});
console.log(JSON.stringify({ ok: true, deliveredTo: recipient, ruc: driver.ruc, name: driver.legalName }));
await db.$disconnect();
