import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import { db } from './lib.js';

type AuthorizedMemberInvoice = {
  cooperativeId: string;
  accessKey: string | null;
  environment: string;
  establishment: string;
  emissionPoint: string;
  sequence: number;
  description: string;
  subtotalCents: number;
  vatCents: number;
  totalCents: number;
  authorizedAt: Date | null;
  createdAt: Date;
};

type InvoiceIssuer = {
  ruc: string;
  legalName: string;
};

type InvoiceRecipient = { ruc: string };

export function authorizedXmlBuyerRuc(authorizedXml: Buffer) {
  return authorizedXml.toString('utf8').match(/<identificacionComprador(?:\s[^>]*)?>([^<]+)<\/identificacionComprador>/i)?.[1]?.trim() ?? null;
}

/**
 * Makes a production invoice issued by a member visible as a purchase of its
 * cooperative. Both the live SRI import and this mirror use the access key, so
 * the same tax document can never be displayed twice.
 */
export async function mirrorAuthorizedMemberInvoice(
  invoice: AuthorizedMemberInvoice,
  issuer: InvoiceIssuer,
  recipient: InvoiceRecipient,
  authorizedXml: Buffer,
) {
  if (invoice.environment !== 'PRODUCTION' || !invoice.accessKey || !authorizedXml.length) return null;
  if (authorizedXmlBuyerRuc(authorizedXml) !== recipient.ruc) return null;

  const sha256 = crypto.createHash('sha256').update(authorizedXml).digest('hex');
  const data = {
    cooperativeId: invoice.cooperativeId,
    accessKey: invoice.accessKey,
    issuerRuc: issuer.ruc,
    issuerName: issuer.legalName,
    documentNumber: `${invoice.establishment}-${invoice.emissionPoint}-${String(invoice.sequence).padStart(9, '0')}`,
    issuedAt: invoice.authorizedAt ?? invoice.createdAt,
    subtotalCents: invoice.subtotalCents,
    vatCents: invoice.vatCents,
    totalCents: invoice.totalCents,
    description: invoice.description,
    xml: Uint8Array.from(authorizedXml),
    sha256,
  };

  const existing = await db.cooperativeExpense.findFirst({
    where: { OR: [{ accessKey: invoice.accessKey }, { sha256 }] },
    select: { id: true },
  });
  if (existing) return db.cooperativeExpense.update({ where: { id: existing.id }, data });

  try {
    return await db.cooperativeExpense.create({ data });
  } catch (error) {
    // Another importer may have stored the same SRI document concurrently.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
    return db.cooperativeExpense.findFirst({ where: { OR: [{ accessKey: invoice.accessKey }, { sha256 }] } });
  }
}
