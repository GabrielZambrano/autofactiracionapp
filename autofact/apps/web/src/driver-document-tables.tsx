import { useState } from "react";

const API = "/api/v1";
const money = (value: number) => `$${((value || 0) / 100).toFixed(2)}`;
const invoiceNumber = (row: any) => `${row.establishment}-${row.emissionPoint}-${String(row.sequence).padStart(9, "0")}`;
const responseData = (row: any) => row?.sriResponse && typeof row.sriResponse === "object" ? row.sriResponse : {};

function buyerName(row: any, driver: any) {
  const detail = responseData(row);
  return detail.customerName || detail.buyerName || detail.razonSocialComprador
    || (detail.buyerMode === "COOPERATIVE" ? driver.cooperative?.legalName : null)
    || "Cliente pendiente de recuperar";
}
function buyerId(row: any, driver: any) {
  const detail = responseData(row);
  return detail.customerRuc || detail.buyerRuc || detail.identificacionComprador
    || (detail.buyerMode === "COOPERATIVE" ? driver.cooperative?.ruc : null)
    || "No disponible en el reporte SRI";
}
function artifacts(row: any) { return new Set((row.artifacts || []).map((item: any) => item.kind)); }

async function download(path: string, fallbackName: string) {
  const token = localStorage.getItem("token");
  const response = await fetch(`${API}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!response.ok) {
    let message = "No se pudo descargar el archivo";
    try { message = (await response.json()).message || message; } catch { /* respuesta no JSON */ }
    throw new Error(message);
  }
  const disposition = response.headers.get("content-disposition") || "";
  const filename = disposition.match(/filename="([^"]+)"/)?.[1] || fallbackName;
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a"); anchor.href = url; anchor.download = filename; anchor.click();
  URL.revokeObjectURL(url);
}

export function DriverDocumentTables({ driver, sales, testSales, purchases, periodLabel, setMessage }: { driver: any; sales: any[]; testSales: any[]; purchases: any[]; periodLabel: string; setMessage: (value: string) => void }) {
  const [expanded, setExpanded] = useState<"sales" | "purchases" | null>(null);
  const [preview, setPreview] = useState<{ kind: "sale" | "purchase"; row: any } | null>(null);
  const run = (task: Promise<void>) => task.catch((error) => setMessage(error.message));
  const salesTotal = sales.reduce((sum: number, row: any) => sum + (row.totalCents || 0), 0);
  const purchaseTotal = purchases.reduce((sum: number, row: any) => sum + (row.totalCents || 0), 0);

  function salePdf(row: any) {
    const kinds = artifacts(row);
    return kinds.has("RIDE_PDF")
      ? download(`/invoices/${row.id}/artifacts/RIDE_PDF`, `factura-${invoiceNumber(row)}.pdf`)
      : download(`/invoices/${row.id}/imported-pdf`, `factura-${invoiceNumber(row)}.pdf`);
  }
  function saleXml(row: any) { return download(`/invoices/${row.id}/artifacts/AUTHORIZED_XML`, `factura-${invoiceNumber(row)}.xml`); }
  function purchasePdf(row: any) { return download(`/drivers/${driver.id}/expenses/${row.id}/pdf`, `compra-${row.documentNumber}.pdf`); }
  function purchaseXml(row: any) { return download(`/drivers/${driver.id}/expenses/${row.id}/xml`, `compra-${row.documentNumber}.xml`); }

  return <>
    <div className={`tax-tables current-document-tables${expanded ? " single-table" : ""}`}>
      {expanded !== "purchases" && <section className={`panel document-panel${expanded === "sales" ? " expanded" : ""}`}>
        <div className="tablehead"><h2>Ventas {periodLabel}</h2><div className="table-tools"><div className="table-metrics"><span className="document-count"><b>{sales.length}</b><small>documentos</small></span><span className="document-total"><small>Total</small><b>{money(salesTotal)}</b></span></div><button onClick={() => setExpanded(expanded === "sales" ? null : "sales")}>{expanded === "sales" ? "Cerrar tabla" : "Abrir tabla"}</button></div></div>
        <div className="table-scroll"><table><thead><tr><th>Fecha</th><th>Cliente</th>{expanded === "sales" && <th>RUC / cédula</th>}<th>Comprobante</th>{expanded === "sales" && <><th>Clave de acceso</th><th>Descripción</th><th>Subtotal</th><th>IVA</th><th>Estado</th></>}<th>Total</th><th>Descargas</th></tr></thead>
          <tbody>{sales.map((row: any) => { const kinds = artifacts(row); const canPdf = kinds.has("RIDE_PDF") || Boolean(responseData(row).importedFrom); return <tr key={row.id}><td>{new Date(row.authorizedAt || row.createdAt).toLocaleDateString("es-EC")}</td><td>{buyerName(row, driver)}{expanded !== "sales" && <small>{buyerId(row, driver)}</small>}</td>{expanded === "sales" && <td>{buyerId(row, driver)}</td>}<td>{invoiceNumber(row)}</td>{expanded === "sales" && <><td className="access-key-cell"><code>{row.accessKey || "No disponible"}</code></td><td className="table-description"><span className="description-preview"><span>{row.description || "Factura emitida"}</span></span></td><td>{money(row.subtotalCents)}</td><td>{money(row.vatCents)}</td><td>{row.status === "AUTHORIZED" ? "Autorizada" : row.status}</td></>}<td><b>{money(row.totalCents)}</b></td><td className="document-downloads"><button onClick={() => setPreview({ kind: "sale", row })}>Ver factura</button>{canPdf && <button className="primary" onClick={() => run(salePdf(row))}>Descargar PDF</button>}{kinds.has("AUTHORIZED_XML") && <button onClick={() => run(saleXml(row))}>XML</button>}</td></tr>; })}</tbody>
        </table></div>
      </section>}
      {expanded !== "sales" && <section className={`panel document-panel${expanded === "purchases" ? " expanded" : ""}`}>
        <div className="tablehead"><h2>Compras {periodLabel}</h2><div className="table-tools"><div className="table-metrics"><span className="document-count"><b>{purchases.length}</b><small>documentos</small></span><span className="document-total"><small>Total</small><b>{money(purchaseTotal)}</b></span></div><button onClick={() => setExpanded(expanded === "purchases" ? null : "purchases")}>{expanded === "purchases" ? "Cerrar tabla" : "Abrir tabla"}</button></div></div>
        <div className="table-scroll"><table><thead><tr><th>Fecha</th><th>Proveedor</th>{expanded === "purchases" && <th>RUC</th>}<th>Factura</th>{expanded === "purchases" && <><th>Clave de acceso</th><th>Descripción</th><th>Subtotal</th><th>IVA</th></>}<th>Total</th><th>Descargas</th></tr></thead>
          <tbody>{purchases.map((row: any) => <tr key={row.id}><td>{new Date(row.issuedAt).toLocaleDateString("es-EC")}</td><td>{row.issuerName}{expanded !== "purchases" && <small>{row.issuerRuc}</small>}</td>{expanded === "purchases" && <td>{row.issuerRuc}</td>}<td>{row.documentNumber}</td>{expanded === "purchases" && <><td className="access-key-cell"><code>{row.accessKey}</code></td><td className="table-description"><span className="description-preview"><span>{row.description || "Factura recibida"}</span></span></td><td>{money(row.subtotalCents)}</td><td>{money(row.vatCents)}</td></>}<td><b>{money(row.totalCents)}</b></td><td className="document-downloads"><button onClick={() => setPreview({ kind: "purchase", row })}>Ver factura</button><button className="primary" onClick={() => run(purchasePdf(row))}>Descargar PDF</button><button onClick={() => run(purchaseXml(row))}>XML</button></td></tr>)}</tbody>
        </table></div>
      </section>}
    </div>
    {testSales.length > 0 && <section className="panel testing-invoice-report"><div className="tablehead"><div><small>REPORTE NO CONTABLE</small><h2>Comprobantes de prueba {periodLabel}</h2></div><span>{testSales.length} excluidos de totales, IVA y proyección</span></div><div className="table-scroll"><table><thead><tr><th>Fecha</th><th>Comprobante</th><th>Cliente</th><th>Estado</th><th>Total referencial</th><th /></tr></thead><tbody>{testSales.map((row: any) => <tr key={row.id}><td>{new Date(row.authorizedAt || row.createdAt).toLocaleDateString("es-EC")}</td><td>{invoiceNumber(row)}</td><td>{buyerName(row, driver)}</td><td><span className="test-environment-badge">SRI PRUEBAS · AUTORIZADA</span></td><td>{money(row.totalCents)}</td><td><button onClick={() => setPreview({ kind: "sale", row })}>Ver factura</button></td></tr>)}</tbody></table></div></section>}
    {preview && (() => { const row = preview.row; const sale = preview.kind === "sale"; const number = sale ? invoiceNumber(row) : row.documentNumber; const kinds = sale ? artifacts(row) : new Set<string>(); const canPdf = !sale || kinds.has("RIDE_PDF") || Boolean(responseData(row).importedFrom); return <div className="modalback" onMouseDown={(event) => event.target === event.currentTarget && setPreview(null)}><article className="modal company-modal invoice-preview-modal"><button type="button" className="modalclose" onClick={() => setPreview(null)}>×</button><small>{sale ? `${row.environment === "TESTING" ? "SRI PRUEBAS · " : ""}FACTURA EMITIDA · VENTA` : "FACTURA RECIBIDA · COMPRA"}</small><h2>{number}</h2><div className="invoice-preview-grid"><div><span>Fecha</span><b>{new Date(sale ? row.authorizedAt || row.createdAt : row.issuedAt).toLocaleDateString("es-EC")}</b></div><div><span>Estado</span><b>{sale ? row.environment === "TESTING" ? "Autorizada en pruebas · no contable" : "Autorizada" : "Registrada"}</b></div><div><span>{sale ? "Cliente" : "Proveedor"}</span><b>{sale ? buyerName(row, driver) : row.issuerName}</b></div><div><span>RUC / cédula</span><b>{sale ? buyerId(row, driver) : row.issuerRuc}</b></div><div className="wide"><span>Clave de acceso</span><code>{row.accessKey || "No disponible"}</code></div><div><span>Subtotal</span><b>{money(row.subtotalCents)}</b></div><div><span>IVA</span><b>{money(row.vatCents)}</b></div><div><span>Total</span><b>{money(row.totalCents)}</b></div><div className="wide invoice-preview-description"><span>Descripción</span><b>{row.description || (sale ? "Factura emitida" : "Factura recibida")}</b></div></div><div className="modalactions invoice-preview-actions">{canPdf && <button className="primary" onClick={() => run(sale ? salePdf(row) : purchasePdf(row))}>Descargar PDF</button>}{sale ? kinds.has("AUTHORIZED_XML") && <button onClick={() => run(saleXml(row))}>Descargar XML</button> : <button onClick={() => run(purchaseXml(row))}>Descargar XML</button>}<button type="button" onClick={() => setPreview(null)}>Cerrar</button></div></article></div>; })()}
  </>;
}
