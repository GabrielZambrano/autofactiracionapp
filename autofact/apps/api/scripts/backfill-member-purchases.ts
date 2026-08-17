import { readArtifact } from '../src/artifacts.js';
import { db } from '../src/lib.js';
import { authorizedXmlBuyerRuc, mirrorAuthorizedMemberInvoice } from '../src/member-purchase.js';

let recovered = 0;
let alreadyPresent = 0;
let withoutXml = 0;
let wrongRecipientRemoved = 0;

const invoices = await db.invoice.findMany({
  where: { status: 'AUTHORIZED', environment: 'PRODUCTION', accessKey: { not: null } },
  include: {
    driver: { select: { ruc: true, legalName: true } },
    cooperative: { select: { ruc: true } },
    artifacts: { where: { kind: 'AUTHORIZED_XML' }, select: { storageKey: true }, take: 1 },
  },
  orderBy: { createdAt: 'asc' },
});

for (const invoice of invoices) {
  if (!invoice.accessKey) continue;
  const artifact = invoice.artifacts[0];
  if (!artifact) {
    withoutXml += 1;
    continue;
  }
  const xml = await readArtifact(artifact.storageKey);
  const existing = await db.cooperativeExpense.findUnique({ where: { accessKey: invoice.accessKey }, select: { id: true } });
  if (authorizedXmlBuyerRuc(xml) !== invoice.cooperative.ruc) {
    if (existing) {
      await db.cooperativeExpense.delete({ where: { id: existing.id } });
      wrongRecipientRemoved += 1;
    }
    continue;
  }
  if (existing) {
    alreadyPresent += 1;
    continue;
  }
  await mirrorAuthorizedMemberInvoice(invoice, invoice.driver, invoice.cooperative, xml);
  recovered += 1;
}

const requestedKey = process.argv[2];
const verified = requestedKey
  ? await db.cooperativeExpense.findUnique({
      where: { accessKey: requestedKey },
      select: { documentNumber: true, issuerName: true, totalCents: true, cooperativeId: true },
    })
  : undefined;
console.log(JSON.stringify({ analyzed: invoices.length, recovered, alreadyPresent, withoutXml, wrongRecipientRemoved, ...(requestedKey ? { verified } : {}) }));
await db.$disconnect();
