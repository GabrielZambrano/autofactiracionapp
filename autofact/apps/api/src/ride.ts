import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { config } from './config.js';

const money = (cents: number) => (cents / 100).toFixed(2);
export async function generateRidePdf({ invoice, driver, cooperative, authorization }: { invoice: any; driver: any; cooperative: any; authorization: any }) {
  const qr = await QRCode.toBuffer(invoice.accessKey, { width: 180, margin: 1 });
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `RIDE ${driver.establishment}-${driver.emissionPoint}-${String(invoice.sequence).padStart(9, '0')}`, Author: driver.legalName } });
  const chunks: Buffer[] = []; doc.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
  const finished = new Promise<void>((resolve, reject) => { doc.on('end', resolve); doc.on('error', reject); });
  const tax = (driver.validationData ?? {}) as Record<string, string>;
  doc.font('Helvetica-Bold').fontSize(15).text(driver.tradeName || driver.legalName, 45, 50, { width: 245 });
  doc.font('Helvetica').fontSize(8).text(driver.legalName, 45, 90, { width: 245 });
  doc.text(`Dirección matriz: ${tax.address || 'No informada'}`, 45, 112, { width: 245 });
  doc.text(`Régimen: ${tax.regime || 'GENERAL'}`, 45, 144, { width: 245 });
  doc.text(`Obligado a llevar contabilidad: NO`, 45, 160, { width: 245 });
  doc.roundedRect(310, 40, 245, 180, 8).stroke();
  doc.font('Helvetica-Bold').fontSize(11).text(`R.U.C.: ${driver.ruc}`, 325, 55); doc.fontSize(16).text('FACTURA', 325, 78);
  doc.fontSize(10).text(`No. ${driver.establishment}-${driver.emissionPoint}-${String(invoice.sequence).padStart(9, '0')}`, 325, 105);
  doc.fontSize(8).text('NÚMERO DE AUTORIZACIÓN', 325, 132); doc.font('Helvetica').fontSize(7).text(invoice.accessKey, 325, 145, { width: 215 });
  doc.font('Helvetica-Bold').fontSize(8).text(`FECHA AUTORIZACIÓN:`, 325, 170); doc.font('Helvetica').text(new Date(authorization.fechaAutorizacion).toLocaleString('es-EC', { timeZone: 'America/Guayaquil' }), 425, 170);
  doc.font('Helvetica-Bold').text(`AMBIENTE: ${invoice.environment === 'PRODUCTION' ? 'PRODUCCIÓN' : 'PRUEBAS'}`, 325, 190);
  doc.roundedRect(40, 240, 515, 90, 5).stroke(); doc.font('Helvetica-Bold').fontSize(8).text('Razón social / nombres:', 52, 255); doc.font('Helvetica').text(cooperative.legalName, 180, 255);
  doc.font('Helvetica-Bold').text('Identificación:', 52, 275); doc.font('Helvetica').text(cooperative.ruc, 130, 275); doc.font('Helvetica-Bold').text('Fecha:', 320, 275); doc.font('Helvetica').text(new Date(invoice.createdAt).toLocaleDateString('es-EC'), 360, 275);
  doc.font('Helvetica-Bold').text('Dirección:', 52, 295); doc.font('Helvetica').text(cooperative.address || 'No informada', 110, 295, { width: 420 });
  const y = 360; doc.font('Helvetica-Bold').text('Código', 45, y).text('Descripción', 115, y).text('Cantidad', 350, y).text('Precio unitario', 410, y).text('Total', 510, y);
  doc.moveTo(40, y + 16).lineTo(555, y + 16).stroke(); doc.font('Helvetica').text('SERVICIO', 45, y + 27).text(invoice.description, 115, y + 27, { width: 225 }).text('1.00', 350, y + 27).text(money(invoice.subtotalCents), 420, y + 27).text(money(invoice.subtotalCents), 515, y + 27);
  doc.image(qr, 45, 480, { width: 105 }); doc.font('Helvetica-Bold').fontSize(8).text('CLAVE DE ACCESO', 165, 485); doc.font('Helvetica').fontSize(7).text(invoice.accessKey, 165, 500, { width: 240 });
  doc.font('Helvetica').fontSize(8).text('SUBTOTAL SIN IMPUESTOS:', 405, 485).text(money(invoice.subtotalCents), 515, 485, { width: 40, align: 'right' }); doc.text('IVA:', 405, 505).text(money(invoice.vatCents), 515, 505, { width: 40, align: 'right' }); doc.font('Helvetica-Bold').fontSize(10).text('VALOR TOTAL:', 405, 530).text(money(invoice.totalCents), 515, 530, { width: 40, align: 'right' });
  doc.font('Helvetica').fontSize(7).text(`Correo: ${cooperative.email}`, 165, 535);
  if (config.SOFTWARE_PROVIDER_RUC) doc.text(`RUC Proveedor: ${config.SOFTWARE_PROVIDER_RUC}`, 165, 548);
  doc.text('Forma de pago: 01 - SIN UTILIZACIÓN DEL SISTEMA FINANCIERO', 45, 610);
  doc.text('Representación Impresa de Documento Electrónico (RIDE) · Ficha técnica SRI 2.34. La información debe coincidir con el XML autorizado por el SRI.', 40, 790, { width: 515, align: 'center' });
  doc.end(); await finished; return Buffer.concat(chunks);
}

export async function generateImportedInvoicePdf({ invoice, driver, source }: { invoice: any; driver: any; source: string }) {
  const doc = new PDFDocument({ size: 'A4', margin: 45, info: { Title: `Registro importado ${invoice.establishment}-${invoice.emissionPoint}-${String(invoice.sequence).padStart(9, '0')}` } });
  const chunks: Buffer[] = []; doc.on('data', (chunk) => chunks.push(Buffer.from(chunk))); const finished = new Promise<void>((resolve, reject) => { doc.on('end', resolve); doc.on('error', reject); });
  doc.rect(40, 40, 515, 58).fill('#fff0e8'); doc.fillColor('#a83c1f').font('Helvetica-Bold').fontSize(15).text('REGISTRO IMPORTADO — NO ES UN RIDE', 58, 58); doc.fillColor('#333').font('Helvetica').fontSize(9).text('Este PDF fue generado por Auto Facturación a partir de información cargada externamente. No sustituye al XML ni al RIDE autorizado por el SRI.', 45, 115, { width: 505 });
  doc.font('Helvetica-Bold').fontSize(18).text('RESUMEN DE FACTURA', 45, 165); doc.fontSize(11).text(`Origen: ${source}`, 45, 200); doc.text(`Emisor: ${driver.legalName}`, 45, 225); doc.text(`RUC: ${driver.ruc}`, 45, 245); doc.text(`Número: ${invoice.establishment}-${invoice.emissionPoint}-${String(invoice.sequence).padStart(9, '0')}`, 45, 265); doc.text(`Fecha registrada: ${new Date(invoice.authorizedAt || invoice.createdAt).toLocaleDateString('es-EC')}`, 45, 285);
  doc.moveTo(45, 320).lineTo(550, 320).stroke(); doc.font('Helvetica').fontSize(10).text(invoice.description || 'Factura importada', 50, 340, { width: 330 }); doc.text(`Subtotal: $${money(invoice.subtotalCents)}`, 400, 340); doc.text(`IVA: $${money(invoice.vatCents)}`, 400, 365); doc.font('Helvetica-Bold').fontSize(12).text(`TOTAL: $${money(invoice.totalCents)}`, 400, 400); if (invoice.accessKey) doc.font('Helvetica').fontSize(8).text(`Clave de acceso informada: ${invoice.accessKey}`, 45, 455, { width: 500 });
  doc.font('Helvetica-Bold').fillColor('#a83c1f').fontSize(9).text('DOCUMENTO INFORMATIVO GENERADO DESDE UNA CARGA EXTERNA', 45, 760, { width: 505, align: 'center' }); doc.end(); await finished; return Buffer.concat(chunks);
}

function decodedXmlValue(xml: string, tag: string) {
  return xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'))?.[1]
    ?.replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim() || '';
}

export function extractExpenseDetails(expense: any) {
  const xml = Buffer.from(expense.xml).toString('utf8').replace(/^\uFEFF/, '');
  const detailBlocks = Array.from(xml.matchAll(/<detalle(?:\s[^>]*)?>([\s\S]*?)<\/detalle>/gi), (match) => match[1]);
  const details = detailBlocks.map((block) => ({
    code: decodedXmlValue(block, 'codigoPrincipal') || decodedXmlValue(block, 'codigoAuxiliar'),
    description: decodedXmlValue(block, 'descripcion') || expense.description || 'Producto o servicio',
    quantity: decodedXmlValue(block, 'cantidad') || '1',
    unitPrice: decodedXmlValue(block, 'precioUnitario') || '',
    discount: decodedXmlValue(block, 'descuento') || '0',
    subtotal: decodedXmlValue(block, 'precioTotalSinImpuesto') || '',
  }));
  if (!details.length) details.push({ code: '', description: expense.description || 'Factura recibida', quantity: '1', unitPrice: money(expense.subtotalCents), discount: '0', subtotal: money(expense.subtotalCents) });
  return details;
}

export async function generateExpensePdf({ expense, company }: { expense: any; company: any }) {
  const xml = Buffer.from(expense.xml).toString('utf8').replace(/^\uFEFF/, '');
  const details = extractExpenseDetails(expense);

  const doc = new PDFDocument({ size: 'A4', margin: 42, info: { Title: `Comprobante recibido ${expense.documentNumber}`, Author: company.legalName } });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
  const finished = new Promise<void>((resolve, reject) => { doc.on('end', resolve); doc.on('error', reject); });
  const accessKey = expense.accessKey || decodedXmlValue(xml, 'claveAcceso') || decodedXmlValue(xml, 'numeroAutorizacion');
  const authorizationDate = decodedXmlValue(xml, 'fechaAutorizacion');
  const buyerName = decodedXmlValue(xml, 'razonSocialComprador') || company.legalName;
  const buyerRuc = decodedXmlValue(xml, 'identificacionComprador') || company.ruc;
  const issuerAddress = decodedXmlValue(xml, 'dirMatriz') || 'No informada';
  const buyerAddress = decodedXmlValue(xml, 'direccionComprador') || 'No informada';

  doc.rect(0, 0, 595, 122).fill('#102947');
  doc.fillColor('#fff').font('Helvetica-Bold').fontSize(20).text('COMPROBANTE ELECTRÓNICO RECIBIDO', 42, 38);
  doc.font('Helvetica').fontSize(9).text('Representación legible generada desde el XML autorizado y almacenado por el sistema.', 42, 75, { width: 500 });
  doc.fillColor('#102947').font('Helvetica-Bold').fontSize(16).text(expense.issuerName || decodedXmlValue(xml, 'razonSocial') || 'Emisor', 42, 148, { width: 330 });
  doc.font('Helvetica').fontSize(9).text(`RUC emisor: ${expense.issuerRuc || decodedXmlValue(xml, 'ruc')}`, 42, 178);
  doc.text(`Dirección matriz: ${issuerAddress}`, 42, 195, { width: 330 });
  doc.roundedRect(388, 140, 165, 82, 6).stroke('#7890a8');
  doc.font('Helvetica-Bold').fontSize(13).text('FACTURA', 405, 157);
  doc.fontSize(10).text(expense.documentNumber || 'Sin número', 405, 182, { width: 135 });
  doc.font('Helvetica').fontSize(8).text(`Emisión: ${new Date(expense.issuedAt).toLocaleDateString('es-EC', { timeZone: 'UTC' })}`, 405, 202);

  doc.roundedRect(42, 245, 511, 84, 5).stroke('#7890a8');
  doc.font('Helvetica-Bold').fontSize(9).text('Receptor:', 54, 260); doc.font('Helvetica').text(buyerName, 125, 260, { width: 410 });
  doc.font('Helvetica-Bold').text('Identificación:', 54, 282); doc.font('Helvetica').text(buyerRuc, 132, 282);
  doc.font('Helvetica-Bold').text('Dirección:', 290, 282); doc.font('Helvetica').text(buyerAddress, 345, 282, { width: 190 });
  if (authorizationDate) { doc.font('Helvetica-Bold').text('Autorización:', 54, 304); doc.font('Helvetica').text(authorizationDate, 132, 304); }

  let y = 360;
  const drawHeader = () => {
    doc.fillColor('#102947').font('Helvetica-Bold').fontSize(8);
    doc.text('CÓDIGO', 42, y).text('DESCRIPCIÓN', 100, y).text('CANT.', 340, y).text('P. UNIT.', 390, y).text('DESC.', 445, y).text('SUBTOTAL', 497, y);
    doc.moveTo(42, y + 14).lineTo(553, y + 14).stroke('#7890a8');
    y += 24;
  };
  drawHeader();
  for (const item of details) {
    const rowHeight = Math.max(28, doc.heightOfString(item.description, { width: 225 }) + 9);
    if (y + rowHeight > 690) { doc.addPage(); y = 55; drawHeader(); }
    doc.fillColor('#26394d').font('Helvetica').fontSize(8);
    doc.text(item.code, 42, y, { width: 52 }).text(item.description, 100, y, { width: 225 }).text(item.quantity, 340, y, { width: 42, align: 'right' }).text(item.unitPrice, 390, y, { width: 48, align: 'right' }).text(item.discount, 445, y, { width: 44, align: 'right' }).text(item.subtotal, 497, y, { width: 56, align: 'right' });
    y += rowHeight;
    doc.moveTo(42, y - 4).lineTo(553, y - 4).stroke('#d6dfe7');
  }
  if (y > 650) { doc.addPage(); y = 55; }
  y += 14;
  doc.font('Helvetica').fontSize(9).text(`Subtotal sin impuestos: $${money(expense.subtotalCents)}`, 365, y, { width: 188, align: 'right' });
  doc.text(`IVA: $${money(expense.vatCents)}`, 365, y + 20, { width: 188, align: 'right' });
  doc.font('Helvetica-Bold').fontSize(12).text(`TOTAL: $${money(expense.totalCents)}`, 365, y + 45, { width: 188, align: 'right' });
  doc.font('Helvetica-Bold').fontSize(8).text('CLAVE DE ACCESO', 42, y + 8);
  doc.font('Helvetica').fontSize(7).text(accessKey || 'No disponible', 42, y + 24, { width: 305 });
  doc.fontSize(7).fillColor('#667788').text('Este PDF facilita la lectura. El XML almacenado sigue siendo el documento electrónico fuente.', 42, 775, { width: 511, align: 'center' });
  doc.end();
  await finished;
  return Buffer.concat(chunks);
}
export async function generateFinancialReportPdf({ driver, expenses, invoices, year = new Date().getFullYear(), month }: { driver: any; expenses: any[]; invoices: any[]; year?: number; month?: number }) {
  const doc = new PDFDocument({ size: 'A4', margin: 42, info: { Title: `Resumen financiero ${driver.legalName}` } }); const chunks: Buffer[]=[]; doc.on('data',c=>chunks.push(Buffer.from(c))); const finished=new Promise<void>((resolve,reject)=>{doc.on('end',resolve);doc.on('error',reject)});
  const inPeriod=(value:Date)=>value.getFullYear()===year&&(!month||value.getMonth()+1===month), sales=invoices.filter(i=>inPeriod(new Date(i.authorizedAt||i.createdAt))), purchases=expenses.filter(e=>inPeriod(new Date(e.issuedAt))); const sum=(rows:any[],field:string)=>rows.reduce((total,row)=>total+row[field],0); const salesTotal=sum(sales,'totalCents'),purchaseTotal=sum(purchases,'totalCents'),salesVat=sum(sales,'vatCents'),purchaseVat=sum(purchases,'vatCents'),months=Math.max(1,month?1:year===new Date().getFullYear()?new Date().getMonth()+1:12),projection=Math.round(salesTotal/months*12);
  const isCompany = driver.entityType === 'COOPERATIVE';
  doc.rect(0,0,595,125).fill('#102947'); doc.fillColor('#fff').font('Helvetica-Bold').fontSize(22).text(isCompany ? 'RESUMEN FINANCIERO DE LA EMPRESA' : 'RESUMEN FINANCIERO DEL SOCIO',42,42); doc.font('Helvetica').fontSize(10).text(`Generado: ${new Date().toLocaleString('es-EC')} · Período ${month ? `${String(month).padStart(2,'0')}/${year}` : year}`,42,78); doc.fillColor('#102947').font('Helvetica-Bold').fontSize(17).text(driver.legalName,42,150); doc.font('Helvetica').fontSize(10).text(isCompany ? `RUC: ${driver.ruc} · Contabilidad propia de la empresa` : `RUC: ${driver.ruc} · Cooperativa: ${driver.cooperative.legalName}`,42,178);
  const cards=[['VENTAS',salesTotal],['COMPRAS',purchaseTotal],['BALANCE',salesTotal-purchaseTotal],['IVA ESTIMADO',salesVat-purchaseVat],['PROYECCIÓN ANUAL',projection]]; cards.forEach(([label,value],index)=>{const x=42+(index%3)*172,y=220+Math.floor(index/3)*92;doc.roundedRect(x,y,158,72,7).fill('#f1f6f8');doc.fillColor('#607088').fontSize(8).text(String(label),x+12,y+12);doc.fillColor('#102947').font('Helvetica-Bold').fontSize(17).text(`$${money(Number(value))}`,x+12,y+32)});
  let y=420; doc.font('Helvetica-Bold').fontSize(13).text('EVOLUCIÓN MENSUAL',42,y); y+=28; for(let month=0;month<12;month++){const monthSales=sales.filter(i=>new Date(i.authorizedAt||i.createdAt).getMonth()===month).reduce((t,i)=>t+i.totalCents,0),monthPurchases=purchases.filter(e=>new Date(e.issuedAt).getMonth()===month).reduce((t,e)=>t+e.totalCents,0); doc.font('Helvetica').fontSize(8).text(new Intl.DateTimeFormat('es-EC',{month:'short'}).format(new Date(2026,month,1)),45,y).text(`Ventas $${money(monthSales)}`,105,y).text(`Compras $${money(monthPurchases)}`,240,y).text(`Balance $${money(monthSales-monthPurchases)}`,385,y); y+=20;}
  doc.fillColor('#667').fontSize(7).text('Informe administrativo generado por Auto Facturación. Las cifras importadas dependen de la información suministrada y deben conciliarse con el SRI.',42,780,{width:510,align:'center'}); doc.end(); await finished; return Buffer.concat(chunks);
}
