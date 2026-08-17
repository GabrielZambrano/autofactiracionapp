export type ProviderInvoiceSource = {
  id: string;
  accessKey?: string | null;
  authorizedXml?: Uint8Array | null;
  description?: string;
  buyerRuc?: string | null;
  buyerName?: string | null;
  buyerEmail?: string | null;
  buyerAddress?: string | null;
};

export type ExtractedService = {
  key: string;
  code: string;
  name: string;
  description: string;
  unitPriceCents: number;
  vatBps: 0 | 1500;
  sourceInvoiceIds: string[];
  sourceAccessKeys: string[];
};

export type ExtractedCustomer = {
  identification: string;
  legalName: string;
  email?: string;
  address?: string;
  sourceInvoiceIds: string[];
  sourceAccessKeys: string[];
};

const decode = (value = '') => value.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
const tag = (xml: string, name: string) => decode(xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i'))?.[1]);
const cents = (value: string) => Math.round(Number(value) * 100);

export function normalizeCatalogText(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es-EC').replace(/[^a-z0-9]+/g, ' ').trim();
}

function additionalField(xml: string, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return decode(xml.match(new RegExp(`<campoAdicional[^>]+nombre=["']${escaped}["'][^>]*>([\\s\\S]*?)<\\/campoAdicional>`, 'i'))?.[1]);
}

function invoiceXml(raw: Uint8Array) {
  const xml = Buffer.from(raw).toString('utf8').replace(/^\uFEFF/, '');
  const wrapped = tag(xml, 'comprobante');
  return wrapped.includes('<factura') ? wrapped : xml;
}

export function cleanImportedInvoiceDescription(value: string) {
  const withoutAdditional = value.replace(/[\s\u00a0]+/g, ' ').trim().split(/\binformación\s+adicional\b/i)[0]?.trim() || value;
  return withoutAdditional.replace(/^(?:-?\d+(?:[.,]\d+)?\s+){2,}/, '').replace(/(?:\s+-?\d+(?:[.,]\d+)?){2,}$/, '').trim();
}

function vatBpsForDetail(block: string): 0 | 1500 | null {
  const code = tag(block, 'codigoPorcentaje');
  if (code === '0') return 0;
  if (code === '4') return 1500;
  return null;
}

export function extractProviderInvoiceCatalog(sources: ProviderInvoiceSource[]) {
  const services = new Map<string, ExtractedService>();
  const customers = new Map<string, ExtractedCustomer>();
  const ambiguous: Array<{ invoiceId: string; type: 'SERVICE'; description: string; reason: string }> = [];

  for (const source of sources) {
    const xml = source.authorizedXml?.length ? invoiceXml(source.authorizedXml) : '';
    const identification = tag(xml, 'identificacionComprador') || source.buyerRuc || '';
    const legalName = tag(xml, 'razonSocialComprador') || source.buyerName || '';
    if (identification && legalName && identification !== '9999999999999') {
      const existing = customers.get(identification);
      const email = additionalField(xml, 'Email') || additionalField(xml, 'Correo') || source.buyerEmail || '';
      const address = tag(xml, 'direccionComprador') || source.buyerAddress || '';
      if (existing) {
        if (!existing.email && email) existing.email = email;
        if (!existing.address && address) existing.address = address;
        existing.sourceInvoiceIds.push(source.id);
        if (source.accessKey) existing.sourceAccessKeys.push(source.accessKey);
      } else customers.set(identification, {
        identification, legalName, ...(email ? { email } : {}), ...(address ? { address } : {}),
        sourceInvoiceIds: [source.id], sourceAccessKeys: source.accessKey ? [source.accessKey] : [],
      });
    }

    if (!xml) {
      ambiguous.push({ invoiceId: source.id, type: 'SERVICE', description: cleanImportedInvoiceDescription(source.description || ''), reason: 'El reporte histórico no conserva XML ni código de línea; no se inventó un código de producto' });
      continue;
    }

    const detailBlocks = Array.from(xml.matchAll(/<detalle(?:\s[^>]*)?>([\s\S]*?)<\/detalle>/gi), (match) => match[1]);
    for (const block of detailBlocks) {
      const description = tag(block, 'descripcion');
      const code = tag(block, 'codigoPrincipal') || tag(block, 'codigoAuxiliar');
      const unitPriceCents = cents(tag(block, 'precioUnitario'));
      const vatBps = vatBpsForDetail(block);
      const key = normalizeCatalogText(description);
      if (!description || !key || !code || !Number.isFinite(unitPriceCents) || unitPriceCents < 0 || vatBps === null) {
        ambiguous.push({ invoiceId: source.id, type: 'SERVICE', description, reason: 'Faltan código/precio o la tarifa IVA histórica no está habilitada en el catálogo actual' });
        continue;
      }
      const existing = services.get(key);
      if (existing && (existing.code !== code || existing.unitPriceCents !== unitPriceCents || existing.vatBps !== vatBps)) {
        services.delete(key);
        ambiguous.push({ invoiceId: source.id, type: 'SERVICE', description, reason: 'La misma descripción tiene códigos, precio o IVA diferentes' });
        continue;
      }
      if (existing) {
        existing.sourceInvoiceIds.push(source.id);
        if (source.accessKey) existing.sourceAccessKeys.push(source.accessKey);
      } else services.set(key, {
        key, code, name: description.slice(0, 120), description, unitPriceCents, vatBps,
        sourceInvoiceIds: [source.id], sourceAccessKeys: source.accessKey ? [source.accessKey] : [],
      });
    }
  }
  return { services: [...services.values()], customers: [...customers.values()], ambiguous };
}
