import { createRequire } from 'node:module';
import { generateInvoice, generateInvoiceXml } from 'rsbmk-open-factura';
import { decrypt } from './lib.js';
import { config } from './config.js';

const require = createRequire(import.meta.url);
const { authorizeXml, signXml, validateXml } = require('osodreamer-sri-xml-signer') as {
  signXml(input: { p12Buffer: Uint8Array; password: string; xmlBuffer: Uint8Array }): Promise<string>;
  validateXml(input: { xml: Uint8Array; env: 'test' | 'prod' }): Promise<any>;
  authorizeXml(input: { claveAcceso: string; env: 'test' | 'prod' }): Promise<any>;
};

const money = (cents: number) => (cents / 100).toFixed(2);
const todayEc = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Guayaquil', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date());

type DirectInput = {
  driver: any;
  cooperative: any;
  signature: any;
  sequence: number;
  description: string;
  subtotalCents: number;
  vatCents: number;
  vatBps: number;
  environment: 'testing' | 'production';
};

export function buyerIdentificationType(identification: string) {
  if (identification === '9999999999999') return '07';
  if (/^\d{13}$/.test(identification)) return '04';
  if (/^\d{10}$/.test(identification)) return '05';
  return '06';
}

export async function issueDirectToSri(input: DirectInput) {
  const driverTax = (input.driver.validationData ?? {}) as Record<string, string>;
  const taxRate = input.vatBps === 1500 ? 15 : 0;
  const taxCode = taxRate === 15 ? '4' : '0';
  const totalCents = input.subtotalCents + input.vatCents;
  const emissionDate = todayEc();
  const [day, month, year] = emissionDate.split('/').map(Number);
  const built = generateInvoice({
    infoTributaria: {
      ambiente: input.environment === 'production' ? '2' : '1', tipoEmision: '1',
      razonSocial: input.driver.legalName, nombreComercial: input.driver.tradeName || input.driver.legalName,
      ruc: input.driver.ruc, codDoc: '01', estab: input.driver.establishment,
      ptoEmi: input.driver.emissionPoint, secuencial: String(input.sequence).padStart(9, '0'),
      dirMatriz: driverTax.address || 'ECUADOR',
    },
    infoFactura: {
      fechaEmision: new Date(Date.UTC(year, month - 1, day)), dirEstablecimiento: driverTax.address || 'ECUADOR', obligadoContabilidad: 'NO',
      tipoIdentificacionComprador: buyerIdentificationType(input.cooperative.ruc), razonSocialComprador: input.cooperative.legalName,
      identificacionComprador: input.cooperative.ruc, direccionComprador: input.cooperative.address || 'ECUADOR',
      totalSinImpuestos: money(input.subtotalCents), totalDescuento: '0.00',
      totalConImpuestos: { totalImpuesto: [{ codigo: '2', codigoPorcentaje: taxCode, descuentoAdicional: '0.00', baseImponible: money(input.subtotalCents), tarifa: taxRate.toFixed(2), valor: money(input.vatCents) }] },
      propina: '0.00', importeTotal: money(totalCents), moneda: 'DOLAR',
      pagos: { pago: [{ formaPago: '01', total: money(totalCents), plazo: '0', unidadTiempo: 'dias' }] },
    },
    detalles: { detalle: [{ codigoPrincipal: 'SERVICIO', codigoAuxiliar: 'SERVICIO', descripcion: input.description, cantidad: '1', precioUnitario: money(input.subtotalCents), descuento: '0.00', precioTotalSinImpuesto: money(input.subtotalCents), impuestos: { impuesto: [{ codigo: '2', codigoPorcentaje: taxCode, tarifa: taxRate.toFixed(2), baseImponible: money(input.subtotalCents), valor: money(input.vatCents) }] } }] },
    infoAdicional: { campoAdicional: [
      ...(input.cooperative.ruc === '9999999999999' || !input.cooperative.email ? [] : [{ '@nombre': 'Email', '#': input.cooperative.email }]),
      ...(config.SOFTWARE_PROVIDER_RUC ? [{ '@nombre': 'RUC Proveedor', '#': config.SOFTWARE_PROVIDER_RUC }] : []),
    ] },
  });
  const taxInfo = built.invoice.factura.infoTributaria;
  built.invoice.factura.infoTributaria = { ambiente: taxInfo.ambiente, tipoEmision: taxInfo.tipoEmision, razonSocial: taxInfo.razonSocial, nombreComercial: taxInfo.nombreComercial, ruc: taxInfo.ruc, claveAcceso: built.accessKey, codDoc: taxInfo.codDoc, estab: taxInfo.estab, ptoEmi: taxInfo.ptoEmi, secuencial: taxInfo.secuencial, dirMatriz: taxInfo.dirMatriz };
  delete built.invoice.factura['@xmlns:ds']; delete built.invoice.factura['@xmlns:xsi'];
  built.invoice.factura.infoFactura.fechaEmision = emissionDate;
  if (!/^\d{49}$/.test(built.accessKey)) throw new Error('No se pudo generar una clave de acceso SRI válida');
  const unsignedXml = generateInvoiceXml(built.invoice);
  const cert = decrypt(input.signature.encryptedFile, input.signature.fileIv);
  const password = decrypt(input.signature.encryptedPassword, input.signature.passwordIv).toString('utf8');
  const signedXml = await signXml({ p12Buffer: new Uint8Array(cert), password, xmlBuffer: new TextEncoder().encode(unsignedXml) });
  const env = input.environment === 'production' ? 'prod' : 'test';
  const reception = await validateXml({ xml: new TextEncoder().encode(signedXml), env });
  let authorization: any = null;
  let authorizationError: { message: string; code?: string } | null = null;
  if (reception.estado === 'RECIBIDA') {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    try {
      authorization = await authorizeXml({ claveAcceso: built.accessKey, env });
    } catch (error) {
      authorizationError = {
        message: error instanceof Error ? error.message : 'No fue posible consultar la autorización del SRI',
        ...((error as { code?: unknown } | null)?.code ? { code: String((error as { code: unknown }).code) } : {}),
      };
    }
  }
  return { accessKey: built.accessKey, unsignedXml, signedXml, reception, authorization, authorizationError };
}

export async function authorizeExistingInvoice(accessKey: string, environment: 'testing' | 'production') {
  if (!/^\d{49}$/.test(accessKey)) throw new Error('La factura no tiene una clave de acceso SRI válida');
  return authorizeXml({ claveAcceso: accessKey, env: environment === 'production' ? 'prod' : 'test' });
}
