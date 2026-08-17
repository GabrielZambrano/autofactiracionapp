import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { config } from './config.js';

export type TaxpayerResult = { ruc: string; legalName: string; tradeName?: string; address?: string; email?: string; phone?: string; active: boolean; status: string; activity: string; taxpayerType?: string; regime?: string; checkedAt: string; provider: 'mock' | 'real'; source?: string };
export interface TaxpayerProvider { lookup(ruc: string): Promise<TaxpayerResult>; }
export interface SriProvider {
  submit(xml: string): Promise<{ kind: 'AUTHORIZED' | 'REJECTED' | 'PENDING' | 'TRANSIENT'; accessKey: string; response: unknown; authorizedXml?: string }>;
}
export interface XmlGenerator { generate(input: InvoiceInput): Promise<string>; }
export interface PdfGenerator { generate(input: InvoiceInput, accessKey: string): Promise<Buffer>; }
export type InvoiceInput = { ruc: string; buyerRuc: string; buyerName: string; establishment: string; emissionPoint: string; sequence: number; description: string; subtotalCents: number; vatCents: number };

export class MockTaxpayerProvider implements TaxpayerProvider {
  async lookup(ruc: string): Promise<TaxpayerResult> {
    return { ruc, legalName: `CONTRIBUYENTE DE PRUEBA ${ruc}`, active: true, status: 'ACTIVO', activity: 'TRANSPORTE', checkedAt: new Date().toISOString(), provider: 'mock' };
  }
}
export class LocalTaxpayerProvider implements TaxpayerProvider {
  async lookup(ruc: string): Promise<TaxpayerResult> {
    const env = config.TAXPAYER_API_KEY ? '' : await readFile(config.TAXPAYER_API_ENV_FILE, 'utf8').catch(() => '');
    const apiKey = config.TAXPAYER_API_KEY || env.match(/^API_KEY=(.*)$/m)?.[1]?.trim();
    if (!apiKey) throw new Error('No se encontró API_KEY para la consulta tributaria');
    const directApi = Boolean(config.TAXPAYER_API_KEY);
    const response = await fetch(`${config.TAXPAYER_API_URL}${directApi ? config.TAXPAYER_API_PATH : '/api/ruc'}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey }, body: JSON.stringify(directApi ? { identificacion: ruc } : { ruc }), signal: AbortSignal.timeout(20_000) });
    const payload = await response.json() as { success?: boolean; error?: string; fuente?: string; data?: Record<string, string> };
    if (!response.ok || !payload.success || !payload.data) throw new Error(payload.error || 'No fue posible consultar el RUC');
    const d = payload.data;
    return { ruc: d.identificacion || ruc, legalName: d.razonSocial || '', tradeName: d.nombreComercial || undefined, address: d.direccion || undefined, email: d.correo || undefined, phone: d.telefono || undefined, active: !d.estado || d.estado.toUpperCase() === 'ACTIVO', status: d.estado || 'CONSULTADO', activity: d.actividadEconomica || '', taxpayerType: d.tipoContribuyente || undefined, regime: d.regimen || undefined, checkedAt: new Date().toISOString(), provider: 'real', source: payload.fuente };
  }
}
export class MockSriProvider implements SriProvider {
  async submit(xml: string) {
    if (!config.ALLOW_MOCK_INVOICING) throw new Error('La facturación simulada está deshabilitada');
    const accessKey = crypto.createHash('sha256').update(xml).digest('hex').slice(0, 49);
    return { kind: 'AUTHORIZED' as const, accessKey, response: { ambiente: 'PRUEBAS', estado: 'AUTORIZADO', simulado: true }, authorizedXml: `<autorizacion><comprobante><![CDATA[${xml}]]></comprobante></autorizacion>` };
  }
}
export class BasicXmlGenerator implements XmlGenerator {
  async generate(i: InvoiceInput) {
    const esc = (v: string) => v.replace(/[<>&'\"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);
    return `<?xml version="1.0" encoding="UTF-8"?><factura id="comprobante" version="2.1.0"><infoTributaria><ruc>${i.ruc}</ruc><estab>${i.establishment}</estab><ptoEmi>${i.emissionPoint}</ptoEmi><secuencial>${String(i.sequence).padStart(9, '0')}</secuencial></infoTributaria><infoFactura><identificacionComprador>${i.buyerRuc}</identificacionComprador><razonSocialComprador>${esc(i.buyerName)}</razonSocialComprador><totalSinImpuestos>${(i.subtotalCents / 100).toFixed(2)}</totalSinImpuestos><importeTotal>${((i.subtotalCents + i.vatCents) / 100).toFixed(2)}</importeTotal></infoFactura><detalles><detalle><descripcion>${esc(i.description)}</descripcion></detalle></detalles></factura>`;
  }
}
export class BasicPdfGenerator implements PdfGenerator {
  async generate(i: InvoiceInput, key: string) { return Buffer.from(`RIDE DE PRUEBA\n${i.buyerName}\n${i.description}\nTOTAL ${(i.subtotalCents + i.vatCents) / 100}\nCLAVE ${key}\n`); }
}

export const taxpayerProvider: TaxpayerProvider = new LocalTaxpayerProvider();
export const sriProvider: SriProvider = new MockSriProvider();
export const xmlGenerator: XmlGenerator = new BasicXmlGenerator();
export const pdfGenerator: PdfGenerator = new BasicPdfGenerator();
