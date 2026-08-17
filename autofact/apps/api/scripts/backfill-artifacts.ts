import { db } from '../src/lib.js';
import { storeArtifact } from '../src/artifacts.js';
import { generateRidePdf } from '../src/ride.js';

const invoices = await db.invoice.findMany({ where: { status: 'AUTHORIZED' }, include: { driver: true, cooperative: true, artifacts: true } });
for (const invoice of invoices) {
  const response = invoice.sriResponse as any;
  const authorization = response?.authorization;
  if (!authorization || authorization.estadoAutorizacion !== 'AUTORIZADO') continue;
  if (!invoice.artifacts.some((item) => item.kind === 'AUTHORIZED_XML') && authorization.comprobante) await storeArtifact(invoice.id, 'AUTHORIZED_XML', Buffer.from(String(authorization.comprobante)));
  if (!invoice.artifacts.some((item) => item.kind === 'RIDE_PDF')) await storeArtifact(invoice.id, 'RIDE_PDF', await generateRidePdf({ invoice, driver: invoice.driver, cooperative: invoice.cooperative, authorization }));
  console.log(`Documentos generados para ${invoice.establishment}-${invoice.emissionPoint}-${String(invoice.sequence).padStart(9, '0')}`);
}
await db.$disconnect();
