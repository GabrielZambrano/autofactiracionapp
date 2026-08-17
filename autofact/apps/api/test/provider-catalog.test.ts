import { describe, expect, it } from 'vitest';
import { extractProviderInvoiceCatalog } from '../src/provider-catalog.js';

const invoice = (id: string, buyerRuc: string, description = 'Servicio de transporte') => ({
  id, accessKey: `key-${id}`, authorizedXml: Buffer.from(`<autorizacion><comprobante><![CDATA[<factura><infoFactura><razonSocialComprador>CLIENTE UNO</razonSocialComprador><identificacionComprador>${buyerRuc}</identificacionComprador><direccionComprador>QUITO</direccionComprador></infoFactura><detalles><detalle><codigoPrincipal>SERV-01</codigoPrincipal><descripcion>${description}</descripcion><cantidad>1</cantidad><precioUnitario>10.00</precioUnitario><impuestos><impuesto><codigoPorcentaje>4</codigoPorcentaje></impuesto></impuestos></detalle></detalles><infoAdicional><campoAdicional nombre="Email">cliente@example.com</campoAdicional></infoAdicional></factura>]]></comprobante></autorizacion>`),
});

describe('catálogo desde facturas del proveedor', () => {
  it('deduplica servicios por descripción normalizada y clientes por identificación', () => {
    const result = extractProviderInvoiceCatalog([invoice('1', '1712345678001'), invoice('2', '1712345678001', 'SERVICIO  DE TRANSPORTE')]);
    expect(result.services).toHaveLength(1);
    expect(result.services[0]).toMatchObject({ code: 'SERV-01', unitPriceCents: 1000, vatBps: 1500 });
    expect(result.services[0].sourceInvoiceIds).toEqual(['1', '2']);
    expect(result.customers).toHaveLength(1);
    expect(result.customers[0]).toMatchObject({ identification: '1712345678001', email: 'cliente@example.com', address: 'QUITO' });
  });

  it('no inventa un servicio cuando falta código o la tarifa no está soportada', () => {
    const source = invoice('3', '1712345678001');
    source.authorizedXml = Buffer.from(Buffer.from(source.authorizedXml).toString().replace('<codigoPrincipal>SERV-01</codigoPrincipal>', '').replace('<codigoPorcentaje>4</codigoPorcentaje>', '<codigoPorcentaje>2</codigoPorcentaje>'));
    const result = extractProviderInvoiceCatalog([source]);
    expect(result.services).toHaveLength(0);
    expect(result.ambiguous).toHaveLength(1);
  });

  it('crea el cliente pero deja ambiguo el servicio cuando un reporte histórico no tiene XML', () => {
    const result = extractProviderInvoiceCatalog([{ id: '4', buyerRuc: '1790000000001', buyerName: 'CLIENTE HISTÓRICO', description: '10.00 1000 10.00 0.00 Servicio contable 1.00 0.00 Información Adicional' }]);
    expect(result.customers).toHaveLength(1);
    expect(result.services).toHaveLength(0);
    expect(result.ambiguous[0]).toMatchObject({ description: 'Servicio contable', reason: expect.stringContaining('no se inventó') });
  });
});
