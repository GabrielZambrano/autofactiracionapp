import bcrypt from 'bcryptjs'; import { PrismaClient } from '@prisma/client';
const db = new PrismaClient(); const email = process.env.ADMIN_EMAIL ?? 'admin@example.local'; const password = process.env.ADMIN_PASSWORD ?? 'ChangeMe123!';
await db.user.upsert({ where: { email }, update: {}, create: { email, name: 'Administrador', role: 'ADMIN', passwordHash: await bcrypt.hash(password, 12) } });
console.log(`Administrador creado: ${email}`); await db.$disconnect();
