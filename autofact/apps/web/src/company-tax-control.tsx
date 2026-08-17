import React, { useEffect, useMemo, useRef, useState } from "react";
import { verifyAndSaveSriCredentials } from "./sri-credential-verification";

const API = "/api/v1";

async function request(path: string, options: RequestInit = {}) {
  const token = localStorage.getItem("token");
  const isForm = options.body instanceof FormData;
  const response = await fetch(API + path, {
    ...options,
    headers: {
      ...(!isForm && options.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });
  if (response.status === 401) {
    localStorage.removeItem("token");
    location.reload();
  }
  const raw = response.status === 204 ? "" : await response.text();
  let data: any = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      if (!response.ok)
        throw new Error(
          response.status >= 500
            ? "El servidor está temporalmente no disponible. Espere unos segundos y vuelva a intentar."
            : "El servidor devolvió una respuesta no válida.",
        );
      throw new Error("No se pudo interpretar la respuesta del servidor.");
    }
  }
  if (!response.ok) throw new Error(data?.message || "No se pudo completar la operación");
  return data;
}

function key() {
  return `${Date.now()}-${globalThis.crypto.randomUUID()}`;
}

const money = (value: number) => `$${(value / 100).toFixed(2)}`;
const documentNumber = (row: any) => row.documentNumber || `${row.establishment}-${row.emissionPoint}-${String(row.sequence).padStart(9, "0")}`;
const buyerName = (row: any) => row.buyerName || row.member?.legalName || row.customer?.legalName || "Pendiente de identificar desde RIDE";
const buyerIdentification = (row: any) => row.buyerRuc || row.member?.ruc || row.customer?.identification || "No disponible en el reporte TXT";
const monthNames = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

function invoiceDescription(row: any, fallback: string) {
  const raw = String(row.description || row.sriResponse?.rideDetail || fallback)
    .replace(/[\s\u00a0]+/g, " ")
    .trim();
  const withoutAdditionalInfo = raw.split(/\binformación\s+adicional\b/i)[0]?.trim() || raw;
  const withoutNumericColumns = withoutAdditionalInfo
    .replace(/^(?:-?\d+(?:[.,]\d+)?\s+){2,}/, "")
    .replace(/(?:\s+-?\d+(?:[.,]\d+)?){2,}$/, "")
    .trim();
  return withoutNumericColumns || fallback;
}

function DescriptionPreview({ row, fallback }: { row: any; fallback: string }) {
  const [expanded, setExpanded] = useState(false);
  const description = invoiceDescription(row, fallback);
  const canExpand = description.length > 58;
  return (
    <div className={`description-preview${expanded ? " expanded" : ""}`}>
      <span title={description}>{description}</span>
      {canExpand && (
        <button type="button" onClick={() => setExpanded((value) => !value)}>
          {expanded ? "Ver menos" : "Ver más"}
        </button>
      )}
    </div>
  );
}

type ChartType = "bars" | "lines";

function downloadFinancialChart(rows: { name: string; sales: number; purchases: number }[], year: number, type: ChartType, periodLabel?: string) {
  const width = 1440;
  const height = 560;
  const left = 90;
  const top = 80;
  const chartWidth = 1280;
  const chartHeight = 360;
  const max = Math.max(1, ...rows.flatMap((row) => [row.sales, row.purchases]));
  const moneyLabel = (value: number) => `$${(value / 100).toFixed(0)}`;
  const x = (index: number) => left + (chartWidth / Math.max(1, rows.length)) * (index + 0.5);
  const y = (value: number) => top + chartHeight - (value / max) * chartHeight;
  const grid = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
    const position = top + chartHeight - chartHeight * ratio;
    return `<line x1="${left}" y1="${position}" x2="${left + chartWidth}" y2="${position}" stroke="#29445e" stroke-width="1"/><text x="${left - 15}" y="${position + 5}" text-anchor="end" fill="#8ea6be" font-size="16">${moneyLabel(max * ratio)}</text>`;
  }).join("");
  const labels = rows.map((row, index) => `<text x="${x(index)}" y="${top + chartHeight + 38}" text-anchor="middle" fill="#9bb0c4" font-size="18" font-weight="700">${row.name}</text>`).join("");
  const graphic = type === "bars"
    ? rows.map((row, index) => {
        const salesHeight = Math.max(2, (row.sales / max) * chartHeight);
        const purchaseHeight = Math.max(2, (row.purchases / max) * chartHeight);
        return `<rect x="${x(index) - 22}" y="${top + chartHeight - salesHeight}" width="18" height="${salesHeight}" rx="5" fill="#28b5d4"/><rect x="${x(index) + 4}" y="${top + chartHeight - purchaseHeight}" width="18" height="${purchaseHeight}" rx="5" fill="#e8aa32"/>`;
      }).join("")
    : `<polyline points="${rows.map((row, index) => `${x(index)},${y(row.sales)}`).join(" ")}" fill="none" stroke="#28b5d4" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><polyline points="${rows.map((row, index) => `${x(index)},${y(row.purchases)}`).join(" ")}" fill="none" stroke="#e8aa32" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>${rows.map((row, index) => `<circle cx="${x(index)}" cy="${y(row.sales)}" r="6" fill="#28b5d4"/><circle cx="${x(index)}" cy="${y(row.purchases)}" r="6" fill="#e8aa32"/>`).join("")}`;
  const chartTitle = periodLabel ? `Evolución diaria · ${periodLabel}` : `Evolución mensual ${year}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#102239"/><text x="${left}" y="45" fill="#f2f7fd" font-family="Arial,sans-serif" font-size="28" font-weight="700">${chartTitle} · ${type === "bars" ? "Barras" : "Líneas"}</text><g font-family="Arial,sans-serif">${grid}${graphic}${labels}<rect x="${left}" y="515" width="18" height="18" rx="3" fill="#28b5d4"/><text x="${left + 28}" y="530" fill="#9bb0c4" font-size="18">Ventas</text><rect x="${left + 150}" y="515" width="18" height="18" rx="3" fill="#e8aa32"/><text x="${left + 178}" y="530" fill="#9bb0c4" font-size="18">Compras</text></g></svg>`;
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `grafica-${type === "bars" ? "barras" : "lineas"}-${year}${periodLabel ? `-${periodLabel.toLowerCase().replace(/\s+/g, "-")}` : ""}.svg`;
  anchor.click();
  URL.revokeObjectURL(url);
}
const periodLabels: Record<string, string> = {
  DAY: "Día",
  WEEK: "Semana",
  MONTH: "Mes",
  YEAR: "Año",
};
const jobStatusLabels: Record<string, string> = {
  PENDING: "Pendiente",
  PENDIENTE: "Pendiente",
  PROCESSING: "Procesando",
  PROCESANDO: "Procesando",
  COMPLETED: "Completado",
  COMPLETADO: "Completado",
  SIN_DOCUMENTOS: "Sin documentos",
  SESION_EXPIRADA: "Sesión expirada",
  ERROR_SRI: "Error del SRI",
  ERROR_API: "Error de conexión",
  ERROR_DESCARGA: "Error de descarga",
};

function calendarDate(value: unknown) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return String(value || "Fecha no disponible");
  const [, year, month, day] = match;
  return new Intl.DateTimeFormat("es-EC", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))));
}

function jobPeriod(row: any) {
  const label = periodLabels[row.period_mode] || row.period_mode || "Período";
  const start = calendarDate(row.period_start);
  const end = calendarDate(row.period_end);
  return start === end ? `${label} · ${start}` : `${label} · del ${start} al ${end}`;
}

function isOpenJob(row: any) {
  const status = String(row.status || "").trim().toUpperCase();
  return ["PENDING", "PENDIENTE", "PROCESSING", "PROCESANDO", "WAITING", "EN_ESPERA"].includes(status);
}

function isFailedJob(row: any) {
  const status = String(row.status || "").trim().toUpperCase();
  return /^(ERROR(?:_|$)|FAILED|FALLIDO)/.test(status) || ["SESION_EXPIRADA", "REQUIERE_INTERVENCION"].includes(status);
}
const emptyCustomer = {
  identification: "",
  legalName: "",
  email: "",
  address: "",
  active: true,
};
type ModalName = "signature" | "emission" | "customer" | "invoice" | "credentials" | "job" | "schedule" | "imports" | null;

async function download(path: string, filename: string) {
  const token = localStorage.getItem("token");
  const response = await fetch(API + path, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    let message = "No se pudo descargar";
    try {
      message = (await response.json()).message || message;
    } catch {
      /* binary error */
    }
    throw new Error(message);
  }
  const disposition = response.headers.get("content-disposition") || "";
  const suggested = disposition.match(/filename="([^"]+)"/)?.[1];
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = suggested || filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function openDocument(path: string) {
  const token = localStorage.getItem("token");
  const response = await fetch(API + path, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) throw new Error("No se pudo abrir el documento");
  const url = URL.createObjectURL(await response.blob());
  window.open(url, "_blank", "noopener,noreferrer");
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function modalFromQuery(): ModalName {
  const value = new URLSearchParams(location.search).get("action");
  return ["signature", "emission", "customer", "invoice", "credentials", "job", "schedule", "imports"].includes(value || "") ? (value as ModalName) : null;
}

export function CompanyTaxControlPage({ data, reload }: { data: any; reload: () => Promise<void> }) {
  const company = data.cooperative;
  const expenses = data.expenses || [];
  const invoices = data.invoices || [];
  const signatureForm = useRef<HTMLFormElement>(null);
  const [year, setYear] = useState(new Date().getFullYear());
  const [month, setMonth] = useState(0);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [sri, setSri] = useState<any>(null);
  const [modal, setModal] = useState<ModalName>(() => modalFromQuery());
  const [signatureDetails, setSignatureDetails] = useState<any>(null);
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [customer, setCustomer] = useState(emptyCustomer);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [buyerSearch, setBuyerSearch] = useState("");
  const [invoice, setInvoice] = useState({
    buyerMode: "MEMBER",
    buyerId: "",
    description: company.defaultDescription || "Servicio",
    amount: "10.00",
    vatBps: company.defaultVatBps || 0,
    environment: "TESTING",
    programmed: false,
    weekdays: [1, 2, 3, 4, 5],
    localTime: "08:00",
  });
  const [emission, setEmission] = useState({
    establishment: company.establishment,
    emissionPoint: company.emissionPoint,
    nextSequence: company.nextSequence,
    email: company.email || "",
  });
  const [credentials, setCredentials] = useState({
    username: company.ruc,
    password: "",
  });
  const [credentialProgress, setCredentialProgress] = useState("");
  const [job, setJob] = useState({
    documentDirection: "RECEIVED",
    periodMode: "DAY",
    referenceDate: new Date().toISOString().slice(0, 10),
  });
  const [dailySchedule, setDailySchedule] = useState({
    receivedTime: "02:00",
    issuedTime: "03:00",
    timezone: "America/Guayaquil",
  });
  const [importReceived, setImportReceived] = useState<File | null>(null);
  const [importIssued, setImportIssued] = useState<File | null>(null);
  const [manualFile, setManualFile] = useState<File | null>(null);
  const [expandedTable, setExpandedTable] = useState<"sales" | "purchases" | null>(null);
  const [chartType, setChartType] = useState<ChartType>("bars");
  const [documentPreview, setDocumentPreview] = useState<{ kind: "sale" | "purchase"; row: any } | null>(null);
  const [expandedSales, setExpandedSales] = useState<Set<string>>(() => new Set());
  const [expandedPurchases, setExpandedPurchases] = useState<Set<string>>(() => new Set());

  function toggleExpanded(setter: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) {
    setter((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function refreshSri() {
    try {
      setSri(await request(`/cooperatives/${company.id}/sri-downloads`));
    } catch (error) {
      setMessage((error as Error).message);
    }
  }

  useEffect(() => {
    void refreshSri();
  }, [company.id]);
  useEffect(() => {
    const url = new URL(location.href);
    if (url.searchParams.has("action")) {
      url.searchParams.delete("action");
      history.replaceState({}, "", url);
    }
  }, []);

  async function run(work: () => Promise<any>, success: string, refresh = true) {
    setBusy(true);
    setMessage("");
    try {
      await work();
      if (success) setMessage(success);
      if (refresh) await Promise.all([reload(), refreshSri()]);
      return true;
    } catch (error) {
      setMessage((error as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  function openModal(name: ModalName) {
    if (name === "emission")
      setEmission({
        establishment: company.establishment,
        emissionPoint: company.emissionPoint,
        nextSequence: company.nextSequence,
        email: company.email || "",
      });
    if (name === "signature") setSignatureDetails(null);
    if (name === "customer") {
      setCustomerId(null);
      setCustomer(emptyCustomer);
    }
    if (name === "credentials") {
      setCredentials({
        username: sri?.sriCompany?.username || company.ruc,
        password: "",
      });
      setCredentialProgress("");
    }
    setMessage("");
    setModal(name);
  }

  function editCustomer(row: any) {
    setCustomerId(row.id);
    setCustomer({
      identification: row.identification,
      legalName: row.legalName,
      email: row.email || "",
      address: row.address || "",
      active: row.active,
    });
    setMessage("");
    setModal("customer");
  }

  async function lookupCustomerTaxpayer() {
    const identification = customer.identification.replace(/\D/g, "");
    if (identification.length !== 10 && identification.length !== 13) {
      setMessage("Ingrese una cédula de 10 dígitos o un RUC de 13 dígitos.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const taxpayer = await request("/taxpayers/lookup", {
        method: "POST",
        body: JSON.stringify({ identification }),
      });
      setCustomer((current) => ({
        ...current,
        identification: taxpayer.ruc || identification,
        legalName: taxpayer.legalName || current.legalName,
        email: taxpayer.email || current.email,
        address: taxpayer.address || current.address,
      }));
      setMessage("Datos encontrados. Puede completar o corregir correo y dirección antes de guardar.");
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function openInvoice(programmed = false) {
    setEditingRuleId(null);
    setBuyerSearch("");
    setInvoice({ buyerMode: "MEMBER", buyerId: "", description: company.defaultDescription || "Servicio", amount: "10.00", vatBps: company.defaultVatBps || 0, environment: "TESTING", programmed, weekdays: [1, 2, 3, 4, 5], localTime: "08:00" });
    setMessage("");
    setModal("invoice");
  }

  function editInvoiceRule(rule: any) {
    setEditingRuleId(rule.id);
    setBuyerSearch("");
    setInvoice({ buyerMode: rule.buyerMode, buyerId: rule.memberId || rule.customerId || "", description: rule.description, amount: (rule.amountCents / 100).toFixed(2), vatBps: rule.vatBps, environment: rule.environment, programmed: true, weekdays: rule.weekdays, localTime: rule.localTime });
    setMessage("");
    setModal("invoice");
  }

  const years = useMemo(() => Array.from(new Set([new Date().getFullYear(), ...expenses.map((row: any) => new Date(row.issuedAt).getFullYear()), ...invoices.map((row: any) => new Date(row.authorizedAt || row.createdAt).getFullYear())])).sort((a, b) => b - a), [expenses, invoices]);
  useEffect(() => {
    if (!years.includes(year)) setYear(years[0]);
  }, [years, year]);

  const sales = invoices.filter((row: any) => row.environment === "PRODUCTION" && row.status === "AUTHORIZED" && new Date(row.authorizedAt || row.createdAt).getFullYear() === year);
  const testSales = invoices.filter((row: any) => row.environment === "TESTING" && row.status === "AUTHORIZED" && new Date(row.authorizedAt || row.createdAt).getFullYear() === year);
  const purchases = expenses.filter((row: any) => new Date(row.issuedAt).getFullYear() === year);
  const shownSales = sales
    .filter((row: any) => !month || new Date(row.authorizedAt || row.createdAt).getMonth() === month - 1)
    .sort((left: any, right: any) => new Date(right.authorizedAt || right.createdAt).getTime() - new Date(left.authorizedAt || left.createdAt).getTime());
  const shownPurchases = purchases.filter((row: any) => !month || new Date(row.issuedAt).getMonth() === month - 1);
  const shownTestSales = testSales.filter((row: any) => !month || new Date(row.authorizedAt || row.createdAt).getMonth() === month - 1);
  const salesTotal = sales.reduce((sum: number, row: any) => sum + row.totalCents, 0);
  const purchaseTotal = purchases.reduce((sum: number, row: any) => sum + row.totalCents, 0);
  const salesVat = sales.reduce((sum: number, row: any) => sum + row.vatCents, 0);
  const purchaseVat = purchases.reduce((sum: number, row: any) => sum + row.vatCents, 0);
  const monthly = monthNames.map((name, index) => ({
    name: name.slice(0, 3),
    sales: sales.filter((row: any) => new Date(row.authorizedAt || row.createdAt).getMonth() === index).reduce((sum: number, row: any) => sum + row.totalCents, 0),
    purchases: purchases.filter((row: any) => new Date(row.issuedAt).getMonth() === index).reduce((sum: number, row: any) => sum + row.totalCents, 0),
  }));
  const daily = Array.from({ length: month ? new Date(year, month, 0).getDate() : 0 }, (_, index) => ({
    name: String(index + 1),
    sales: shownSales.filter((row: any) => new Date(row.authorizedAt || row.createdAt).getDate() === index + 1).reduce((sum: number, row: any) => sum + row.totalCents, 0),
    purchases: shownPurchases.filter((row: any) => new Date(row.issuedAt).getDate() === index + 1).reduce((sum: number, row: any) => sum + row.totalCents, 0),
  }));
  const chartRows = month ? daily : monthly;
  const chartPeriodLabel = month ? `${monthNames[month - 1]} ${year}` : undefined;
  const maxChart = Math.max(1, ...chartRows.flatMap((row) => [row.sales, row.purchases]));
  const shownSalesTotal = shownSales.reduce((sum: number, row: any) => sum + row.totalCents, 0);
  const shownPurchaseTotal = shownPurchases.reduce((sum: number, row: any) => sum + row.totalCents, 0);
  const currentDate = new Date();
  const elapsedMonths = year < currentDate.getFullYear() ? 12 : year === currentDate.getFullYear() ? currentDate.getMonth() + 1 : 12;
  const annualProjection = year > currentDate.getFullYear() ? 0 : Math.round((salesTotal / Math.max(1, elapsedMonths)) * 12);
  const buyerRows = (invoice.buyerMode === "MEMBER" ? company.drivers : company.customers).filter((row: any) => !buyerSearch.trim() || `${row.legalName} ${row.ruc || row.identification}`.toLowerCase().includes(buyerSearch.trim().toLowerCase()));
  const signature = company.signatures[0];
  const sriJobs = sri?.jobs || [];
  const visibleSriJobs = Array.from(
    new Map(
      [
        ...sriJobs.filter(isOpenJob),
        ...sriJobs.filter(isFailedJob),
        ...sriJobs.filter((row: any) => !isOpenJob(row) && !isFailedJob(row)).slice(0, 2),
      ].map((row: any) => [row.id, row]),
    ).values(),
  );

  async function validateSignature() {
    if (!signatureForm.current?.reportValidity()) return;
    setBusy(true);
    setMessage("");
    try {
      setSignatureDetails(
        await request(`/cooperatives/${company.id}/signatures/validate`, {
          method: "POST",
          body: new FormData(signatureForm.current),
        }),
      );
    } catch (error) {
      setSignatureDetails(null);
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveSignature(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!signatureDetails) return setMessage("Primero valida el archivo y la contraseña.");
    if (
      await run(
        () =>
          request(`/cooperatives/${company.id}/signatures`, {
            method: "POST",
            body: new FormData(event.currentTarget),
          }),
        "Firma electrónica cifrada y guardada.",
      )
    )
      setModal(null);
  }

  async function submitInvoice(event: React.FormEvent) {
    event.preventDefault();
    const subtotalCents = Math.round(Number(invoice.amount) * 100);
    if (!subtotalCents) return setMessage("Ingresa un valor válido");
    if (invoice.programmed && !invoice.weekdays.length) return setMessage("Selecciona al menos un día para la programación.");
    const payload = {
      buyerMode: invoice.buyerMode,
      buyerId: invoice.buyerMode === "FINAL_CONSUMER" ? undefined : invoice.buyerId,
      description: invoice.description,
      subtotalCents,
      vatBps: Number(invoice.vatBps),
      environment: invoice.environment,
    };
    if (invoice.environment === "PRODUCTION" && !confirm("¿Confirmas que se emitirá una factura real de la empresa en el SRI?")) return;
    const success = invoice.programmed
      ? await run(
          () =>
            request(editingRuleId ? `/cooperatives/${company.id}/invoice-rules/${editingRuleId}` : `/cooperatives/${company.id}/invoice-rules`, {
              method: editingRuleId ? "PUT" : "POST",
              headers: invoice.environment === "PRODUCTION" ? { "X-Confirm-Production": "true" } : {},
              body: JSON.stringify({
                ...payload,
                weekdays: invoice.weekdays,
                localTime: invoice.localTime,
                active: true,
              }),
            }),
          editingRuleId ? "Programación de facturación actualizada." : "Programación de facturación guardada.",
        )
      : await run(
          () =>
            request(`/cooperatives/${company.id}/invoices`, {
              method: "POST",
              headers: {
                "Idempotency-Key": key(),
                ...(invoice.environment === "PRODUCTION" ? { "X-Confirm-Production": "true" } : {}),
              },
              body: JSON.stringify(payload),
            }),
          "Factura procesada y registrada.",
        );
    if (success) setModal(null);
  }

  async function upload(path: string, file: File | null, success: (result: any) => string) {
    if (!file) return false;
    const body = new FormData();
    body.append("file", file);
    return run(
      async () => {
        const result = await request(path, { method: "POST", body });
        setMessage(success(result));
        return result;
      },
      "",
      true,
    );
  }

  return (
    <div className="company-tax-page">
      <div className="tax-toolbar">
        <div>
          <a href={`?view=${company.category === "B" ? "cooperatives_b" : "cooperatives"}`}>← Volver a empresas</a>
          <small>CONTABILIDAD PROPIA DE LA EMPRESA</small>
          <div className="company-title-line">
            <h2>{company.legalName}</h2>
            <span className="company-audience">{company.customers.length} clientes · {company.drivers.length} socios disponibles</span>
          </div>
          <span>
            {company.ruc} · Cooperativa {company.category}
          </span>
        </div>
        <div className="tax-toolbar-actions">
          <button className="primary" onClick={() => download(`/cooperatives/${company.id}/financial-report.pdf?year=${year}&month=${month}`, `informe-${company.ruc}-${year}${month ? `-${month}` : ""}.pdf`).catch((error) => setMessage(error.message))}>
            Descargar informe PDF
          </button>
          <button onClick={() => download(`/cooperatives/${company.id}/financial-report.xlsx?year=${year}&month=${month}`, `control-tributario-${company.ruc}-${year}${month ? `-${month}` : ""}.xlsx`).catch((error) => setMessage(error.message))}>
            Descargar Excel
          </button>
          <label>
            Año
            <select value={year} onChange={(event) => setYear(Number(event.target.value))}>
              {years.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <label>
            Mes
            <select value={month} onChange={(event) => setMonth(Number(event.target.value))}>
              <option value={0}>Todo el año</option>
              {monthNames.map((name, index) => (
                <option value={index + 1} key={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
      {message && <div className={/guardad|procesad|importad|programaci|actualizad|habilitad|sincronizad/i.test(message) ? "notice" : "error"}>{message}</div>}

      <section className="tax-kpis">
        <article>
          <span>Ventas autorizadas</span>
          <b>{money(salesTotal)}</b>
          <small>{sales.length} facturas de la empresa</small>
        </article>
        <article>
          <span>Compras recibidas</span>
          <b>{money(purchaseTotal)}</b>
          <small>{purchases.length} comprobantes</small>
        </article>
        <article>
          <span>Balance</span>
          <b>{money(salesTotal - purchaseTotal)}</b>
          <small>Ventas menos compras</small>
        </article>
        <article>
          <span>IVA estimado</span>
          <b>{money(salesVat - purchaseVat)}</b>
          <small>IVA ventas menos compras</small>
        </article>
        <article>
          <span>Proyección anual</span>
          <b>{money(annualProjection)}</b>
          <small>{year === currentDate.getFullYear() ? `Proyectada con ${elapsedMonths} meses de ${year}` : `Ventas estimadas para ${year}`}</small>
        </article>
      </section>
      <section className="panel tax-chart">
        <div className="tablehead">
          <h2>{month ? `Evolución diaria · ${monthNames[month - 1]} ${year}` : `Evolución mensual ${year}`}</h2>
          <div className="chart-actions">
            <div className="chart-type-switch" aria-label="Tipo de gráfica">
              <button className={chartType === "bars" ? "active" : ""} onClick={() => setChartType("bars")}>Barras</button>
              <button className={chartType === "lines" ? "active" : ""} onClick={() => setChartType("lines")}>Líneas</button>
            </div>
            <button onClick={() => downloadFinancialChart(chartRows, year, "bars", chartPeriodLabel)}>Descargar barras</button>
            <button onClick={() => downloadFinancialChart(chartRows, year, "lines", chartPeriodLabel)}>Descargar líneas</button>
          </div>
        </div>
        {chartType === "bars" ? (
          <div className={`month-chart${month ? " daily-chart" : ""}`} style={{ gridTemplateColumns: `repeat(${chartRows.length}, minmax(${month ? 34 : 50}px, 1fr))` }}>
            {chartRows.map((row) => (
              <div className="month" key={row.name}>
                <div className="bars">
                  <i className="sales-bar" title={`Ventas ${money(row.sales)}`} style={{ height: `${Math.max(2, (row.sales / maxChart) * 130)}px` }} />
                  <i className="purchase-bar" title={`Compras ${money(row.purchases)}`} style={{ height: `${Math.max(2, (row.purchases / maxChart) * 130)}px` }} />
                </div>
                <b>{row.name}</b>
              </div>
            ))}
          </div>
        ) : (
          <div className="line-chart-wrap">
            <svg className="line-chart" viewBox={`0 0 ${Math.max(1200, chartRows.length * 42 + 80)} 180`} style={{ minWidth: `${Math.max(720, chartRows.length * 42 + 80)}px` }} role="img" aria-label={`${month ? "Evolución diaria" : "Evolución mensual"} ${year} en líneas`}>
              {[0, 0.5, 1].map((ratio) => <line key={ratio} x1="40" y1={145 - ratio * 120} x2={Math.max(1160, chartRows.length * 42 + 40)} y2={145 - ratio * 120} />)}
              <polyline className="sales-line" points={chartRows.map((row, index) => `${65 + index * (month ? 42 : 95)},${145 - (row.sales / maxChart) * 120}`).join(" ")} />
              <polyline className="purchase-line" points={chartRows.map((row, index) => `${65 + index * (month ? 42 : 95)},${145 - (row.purchases / maxChart) * 120}`).join(" ")} />
              {chartRows.map((row, index) => (
                <g key={row.name}>
                  <circle className="sales-point" cx={65 + index * (month ? 42 : 95)} cy={145 - (row.sales / maxChart) * 120} r="4" />
                  <circle className="purchase-point" cx={65 + index * (month ? 42 : 95)} cy={145 - (row.purchases / maxChart) * 120} r="4" />
                  <text x={65 + index * (month ? 42 : 95)} y="174" textAnchor="middle">{row.name}</text>
                </g>
              ))}
            </svg>
          </div>
        )}
        <div className="chart-legend">
          <span>■ Ventas</span>
          <span>■ Compras</span>
        </div>
      </section>

      <div className="company-overview-grid">
        <section className="panel company-summary-card">
          <div className="tablehead">
            <div>
              <small>IDENTIDAD TRIBUTARIA</small>
              <h2>Firma y secuencial</h2>
            </div>
            <button onClick={() => openModal("emission")}>Editar</button>
          </div>
          <div className="signature-summary">
            <div>
              <b>{signature ? `Firma ${signature.status}` : "Sin firma cargada"}</b>
              <span>{signature?.expiresAt ? `Vence ${new Date(signature.expiresAt).toLocaleDateString("es-EC")}` : "Requerida para emitir"}</span>
            </div>
            <button onClick={() => openModal("signature")}>{signature ? "Renovar" : "Configurar"}</button>
          </div>
          <div className="sequence-summary">
            <span>Próximo comprobante</span>
            <b>
              {company.establishment}-{company.emissionPoint}-{String(company.nextSequence || 0).padStart(9, "0")}
            </b>
          </div>
        </section>
        <section className="panel company-summary-card">
          <div className="tablehead">
            <div>
              <small>CARTERA DE LA EMPRESA</small>
              <h2>Clientes independientes</h2>
            </div>
            <button className="primary" onClick={() => openModal("customer")}>
              Nuevo cliente
            </button>
          </div>
          <div className="mini-list">
            {company.customers.map((row: any) => (
              <div key={row.id}>
                <span>
                  <b>{row.legalName}</b>
                  <small>
                    {row.identification} · {row.email || "Sin correo"}
                  </small>
                </span>
                <button onClick={() => editCustomer(row)}>Editar</button>
              </div>
            ))}
            {!company.customers.length && <p>Aún no hay clientes independientes.</p>}
          </div>
        </section>
      </div>

      <section className="panel company-billing">
        <div className="tablehead">
          <div>
            <small>FACTURACIÓN DE LA EMPRESA</small>
            <h2>Facturas manuales y programadas</h2>
          </div>
          <div className="company-billing-actions"><button onClick={() => openModal("customer")}>Administrar clientes</button><button onClick={() => openInvoice(false)}>Factura manual</button><button className="primary" onClick={() => openInvoice(true)}>Programar factura</button></div>
        </div>
        <p>Emite a socios, clientes independientes o consumidor final. Las reglas programadas se ejecutan en segundo plano.</p>
        <div className="rule-list">
          {company.invoiceRules.map((rule: any) => (
            <div key={rule.id}>
              <span>
                <b>{rule.member?.legalName || rule.customer?.legalName || "Consumidor final"}</b>
                <small>
                  {rule.weekdays.join(", ")} a las {rule.localTime} · {money(rule.amountCents)} · {rule.environment === "PRODUCTION" ? "Producción" : "Pruebas"}
                </small>
              </span>
              <div>
                <button onClick={() => editInvoiceRule(rule)}>Editar</button>
                <button
                  onClick={() =>
                    void run(
                      () =>
                        request(`/cooperatives/${company.id}/invoice-rules/${rule.id}`, {
                          method: "PATCH",
                          body: JSON.stringify({ active: !rule.active }),
                        }),
                      rule.active ? "Programación pausada." : "Programación activada.",
                    )
                  }
                >
                  {rule.active ? "Pausar" : "Activar"}
                </button>
                <button onClick={() => confirm("¿Eliminar esta programación?") && void run(() => request(`/cooperatives/${company.id}/invoice-rules/${rule.id}`, { method: "DELETE" }), "Programación eliminada.")}>Eliminar</button>
              </div>
            </div>
          ))}
          {!company.invoiceRules.length && <div className="empty-state compact">No hay facturación programada para esta empresa.</div>}
        </div>
      </section>

      <section className="panel sri-tax-control">
        <div className="sri-tax-heading">
          <div>
            <small>AUTOMATIZACIÓN TRIBUTARIA DE LA EMPRESA</small>
            <h2>Descargas recibidas y emitidas del SRI</h2>
            <p>Credencial y archivos aislados para el RUC {company.ruc}.</p>
          </div>
          <span className={`worker-pill ${sri?.automationOnline ? "online" : "offline"}`}>
            <i />
            {sri?.automationOnline ? "Descargador conectado" : "Descargador sin conexión"}
          </span>
        </div>
        <div className="sri-tax-status">
          <article>
            <span>Credencial</span>
            <b>{sri?.sriCompany ? `Cifrada v${sri.sriCompany.credentials_key_version}` : "Sin configurar"}</b>
            <small>{sri?.sriCompany?.username || company.ruc}</small>
          </article>
          <article>
            <span>Recibidos</span>
            <b>{sri?.receivedReports || 0}</b>
            <small>reportes del SRI</small>
          </article>
          <article>
            <span>Emitidos</span>
            <b>{sri?.issuedReports || 0}</b>
            <small>reportes del SRI</small>
          </article>
          <article>
            <span>Programaciones</span>
            <b>{sri?.schedules?.length || 0}</b>
            <small>reglas activas</small>
          </article>
        </div>
        <div className="company-sri-actions">
          <button onClick={() => openModal("credentials")}>Configurar credenciales</button>
          <button className="primary" onClick={() => openModal("job")}>
            Ejecutar descarga
          </button>
          <button onClick={() => openModal("schedule")}>Programar descargas</button>
          <button
            disabled={busy}
            onClick={() =>
              void run(
                () =>
                  request("/sri-downloads/sync", {
                    method: "POST",
                    body: "{}",
                  }),
                "Archivos del SRI sincronizados.",
              )
            }
          >
            Sincronizar ahora
          </button>
        </div>
        <div className="job-list">
          {visibleSriJobs.map((row: any) => (
            <div key={row.id}>
              <span>
                <b>{row.document_direction === "ISSUED" ? "Emitidos · Ventas" : "Recibidos · Compras"}</b>
                <small>{jobPeriod(row)}</small>
                {isFailedJob(row) && row.error_detail && (
                  <small className="job-failure-detail">{row.error_detail}</small>
                )}
              </span>
              <div className="job-list-actions">
                <strong className={isFailedJob(row) ? "failed" : undefined}>{jobStatusLabels[row.status] || row.status}</strong>
                {isFailedJob(row) && (
                  <>
                    <button
                      className="job-retry"
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () =>
                            request(`/sri-downloads/jobs/${row.id}/retry`, {
                              method: "POST",
                              body: "{}",
                            }),
                          "Ejecución reenviada al descargador.",
                        )
                      }
                    >
                      {busy ? "Enviando…" : "Reintentar"}
                    </button>
                    <button
                      className="job-delete"
                      disabled={busy}
                      onClick={() => {
                        if (!window.confirm("¿Eliminar esta ejecución fallida del historial? Las facturas y compras ya registradas se conservarán.")) return;
                        void run(
                          () => request(`/sri-downloads/jobs/${row.id}`, { method: "DELETE" }),
                          "Ejecución eliminada del historial.",
                        );
                      }}
                    >
                      Eliminar
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
          {!visibleSriJobs.length && <div className="empty-state compact">Aún no hay ejecuciones para esta empresa.</div>}
        </div>
      </section>

      <section className="panel company-import-summary">
        <div>
          <small>CARGA MANUAL</small>
          <h2>Importar información de la empresa</h2>
          <p>Reporte recibido, reporte emitido o plantilla Excel para registrar compras y ventas sin duplicarlas.</p>
        </div>
        <button className="primary" onClick={() => openModal("imports")}>
          Abrir formulario de carga
        </button>
      </section>

      {false && (
        <div className="tax-tables legacy-document-tables" aria-hidden="true">
          <section className="panel document-panel">
            <div className="tablehead">
              <h2>Ventas {month ? monthNames[month - 1] : year}</h2>
              <div className="table-tools">
                <span>{shownSales.length} · Total {money(shownSalesTotal)}</span>
                <button onClick={() => setExpandedSales(expandedSales.size === shownSales.length ? new Set() : new Set(shownSales.map((row: any) => row.id)))}>{expandedSales.size === shownSales.length && shownSales.length ? "Cerrar todo" : "Abrir todo"}</button>
              </div>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Cliente</th>
                    <th>Comprobante</th>
                    <th>Subtotal</th>
                    <th>IVA</th>
                    <th>Total</th>
                    <th>Archivos</th>
                    <th>Detalle</th>
                  </tr>
                </thead>
                <tbody>
                  {shownSales.map((row: any) => (
                    <React.Fragment key={row.id}>
                      <tr>
                        <td>{new Date(row.authorizedAt || row.createdAt).toLocaleDateString("es-EC")}</td>
                        <td>
                          {buyerName(row)}
                          <small>{buyerIdentification(row)}</small>
                        </td>
                        <td>{documentNumber(row)}</td>
                        <td>{money(row.subtotalCents)}</td>
                        <td>{money(row.vatCents)}</td>
                        <td>
                          <b>{money(row.totalCents)}</b>
                        </td>
                        <td>
                          {row.hasRide && <button onClick={() => openDocument(`/cooperatives/${company.id}/invoices/${row.id}/pdf`).catch((error) => setMessage(error.message))}>Ver PDF</button>}
                          {row.hasXml && <button onClick={() => download(`/cooperatives/${company.id}/invoices/${row.id}/xml`, "factura.xml").catch((error) => setMessage(error.message))}>XML</button>}
                          {!row.hasRide && !row.hasXml && <small>Sin archivo</small>}
                        </td>
                        <td>
                          <button className="detail-toggle" aria-expanded={expandedSales.has(row.id)} onClick={() => toggleExpanded(setExpandedSales, row.id)}>
                            {expandedSales.has(row.id) ? "Cerrar" : "Ver datos"}
                          </button>
                        </td>
                      </tr>
                      {expandedSales.has(row.id) && (
                        <tr className="document-detail-row">
                          <td colSpan={8}>
                            <div className="document-detail">
                              <div>
                                <span>Cliente</span>
                                <b>{buyerName(row)}</b>
                                <small>{buyerIdentification(row)}</small>
                              </div>
                              <div>
                                <span>Comprobante</span>
                                <b>{documentNumber(row)}</b>
                                <small>{row.status === "AUTHORIZED" ? "Autorizado por el SRI" : row.status}</small>
                              </div>
                              <div className="access-key">
                                <span>Clave de acceso</span>
                                <code>{row.accessKey || "No disponible"}</code>
                              </div>
                              <div>
                                <span>Fecha de autorización</span>
                                <b>{new Date(row.authorizedAt || row.createdAt).toLocaleString("es-EC")}</b>
                              </div>
                              <div>
                                <span>Descripción / detalle</span>
                                <b>{row.description || "Factura emitida"}</b>
                                <small>{(row.sriResponse as any)?.rideDetail || "El detalle del RIDE se mostrará cuando el PDF esté sincronizado."}</small>
                              </div>
                              <div>
                                <span>Valores</span>
                                <b>
                                  {money(row.subtotalCents)} + IVA {money(row.vatCents)}
                                </b>
                                <small>Total {money(row.totalCents)}</small>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <section className="panel document-panel">
            <div className="tablehead">
              <h2>Compras {month ? monthNames[month - 1] : year}</h2>
              <div className="table-tools">
                <span>{shownPurchases.length} · Total {money(shownPurchaseTotal)}</span>
                <button onClick={() => setExpandedPurchases(expandedPurchases.size === shownPurchases.length ? new Set() : new Set(shownPurchases.map((row: any) => row.id)))}>{expandedPurchases.size === shownPurchases.length && shownPurchases.length ? "Cerrar todo" : "Abrir todo"}</button>
              </div>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Proveedor</th>
                    <th>Factura</th>
                    <th>IVA</th>
                    <th>Total</th>
                    <th>Archivo</th>
                    <th>Detalle</th>
                  </tr>
                </thead>
                <tbody>
                  {shownPurchases.map((row: any) => (
                    <React.Fragment key={row.id}>
                      <tr>
                        <td>{new Date(row.issuedAt).toLocaleDateString("es-EC")}</td>
                        <td>
                          {row.issuerName}
                          <small>{row.issuerRuc}</small>
                        </td>
                        <td>{row.documentNumber}</td>
                        <td>{money(row.vatCents)}</td>
                        <td>
                          <b>{money(row.totalCents)}</b>
                        </td>
                        <td>
                          <button onClick={() => download(`/cooperatives/${company.id}/expenses/${row.id}/xml`, "compra.xml").catch((error) => setMessage(error.message))}>XML</button>
                        </td>
                        <td>
                          <button className="detail-toggle" aria-expanded={expandedPurchases.has(row.id)} onClick={() => toggleExpanded(setExpandedPurchases, row.id)}>
                            {expandedPurchases.has(row.id) ? "Cerrar" : "Ver datos"}
                          </button>
                        </td>
                      </tr>
                      {expandedPurchases.has(row.id) && (
                        <tr className="document-detail-row">
                          <td colSpan={7}>
                            <div className="document-detail">
                              <div>
                                <span>Proveedor</span>
                                <b>{row.issuerName}</b>
                                <small>{row.issuerRuc}</small>
                              </div>
                              <div>
                                <span>Comprobante</span>
                                <b>{row.documentNumber}</b>
                                <small>{new Date(row.issuedAt).toLocaleString("es-EC")}</small>
                              </div>
                              <div className="access-key">
                                <span>Clave de acceso</span>
                                <code>{row.accessKey}</code>
                              </div>
                              <div>
                                <span>Descripción / detalle</span>
                                <b>{row.description || "Factura recibida"}</b>
                              </div>
                              <div>
                                <span>Valores</span>
                                <b>
                                  {money(row.subtotalCents)} + IVA {money(row.vatCents)}
                                </b>
                                <small>Total {money(row.totalCents)}</small>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      <div className={`tax-tables current-document-tables${expandedTable ? " single-table" : ""}`}>
        {expandedTable !== "purchases" && (
          <section className={`panel document-panel${expandedTable === "sales" ? " expanded" : ""}`}>
            <div className="tablehead">
              <h2>Ventas {month ? monthNames[month - 1] : year}</h2>
              <div className="table-tools">
                <div className="table-metrics"><span className="document-count"><b>{shownSales.length}</b><small>documentos</small></span><span className="document-total"><small>Total</small><b>{money(shownSalesTotal)}</b></span></div>
                <button aria-expanded={expandedTable === "sales"} onClick={() => setExpandedTable(expandedTable === "sales" ? null : "sales")}>
                  {expandedTable === "sales" ? "Cerrar tabla" : "Abrir tabla"}
                </button>
              </div>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Cliente</th>
                    {expandedTable === "sales" && <th>RUC / cédula</th>}
                    <th>Comprobante</th>
                    {expandedTable === "sales" && (
                      <>
                        <th>Clave de acceso</th>
                        <th>Descripción</th>
                        <th>Subtotal</th>
                        <th>IVA</th>
                        <th>Estado</th>
                      </>
                    )}
                    <th>Total</th>
                    <th>Descargas</th>
                  </tr>
                </thead>
                <tbody>
                  {shownSales.map((row: any) => (
                    <tr key={row.id}>
                      <td>{new Date(row.authorizedAt || row.createdAt).toLocaleDateString("es-EC")}</td>
                      <td>
                        {buyerName(row)}
                        {expandedTable !== "sales" && <small>{buyerIdentification(row)}</small>}
                      </td>
                      {expandedTable === "sales" && <td>{buyerIdentification(row)}</td>}
                      <td>{documentNumber(row)}</td>
                      {expandedTable === "sales" && (
                        <>
                          <td className="access-key-cell">
                            <code>{row.accessKey || "No disponible"}</code>
                          </td>
                          <td className="table-description">
                            <DescriptionPreview row={row} fallback="Factura emitida" />
                          </td>
                          <td>{money(row.subtotalCents)}</td>
                          <td>{money(row.vatCents)}</td>
                          <td>{row.status === "AUTHORIZED" ? "Autorizada" : row.status}</td>
                        </>
                      )}
                      <td>
                        <b>{money(row.totalCents)}</b>
                      </td>
                      <td className="document-downloads">
                        <button onClick={() => setDocumentPreview({ kind: "sale", row })}>
                          Ver factura
                        </button>
                        {row.hasRide && (
                          <button className="primary" onClick={() => download(`/cooperatives/${company.id}/invoices/${row.id}/pdf`, `factura-${documentNumber(row)}.pdf`).catch((error) => setMessage(error.message))}>
                            Descargar PDF
                          </button>
                        )}
                        {row.hasXml && <button onClick={() => download(`/cooperatives/${company.id}/invoices/${row.id}/xml`, `factura-${documentNumber(row)}.xml`).catch((error) => setMessage(error.message))}>XML</button>}
                        {!row.hasRide && !row.hasXml && <small>Sin archivo</small>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
        {expandedTable !== "sales" && (
          <section className={`panel document-panel${expandedTable === "purchases" ? " expanded" : ""}`}>
            <div className="tablehead">
              <h2>Compras {month ? monthNames[month - 1] : year}</h2>
              <div className="table-tools">
                <div className="table-metrics"><span className="document-count"><b>{shownPurchases.length}</b><small>documentos</small></span><span className="document-total"><small>Total</small><b>{money(shownPurchaseTotal)}</b></span></div>
                <button aria-expanded={expandedTable === "purchases"} onClick={() => setExpandedTable(expandedTable === "purchases" ? null : "purchases")}>
                  {expandedTable === "purchases" ? "Cerrar tabla" : "Abrir tabla"}
                </button>
              </div>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Proveedor</th>
                    {expandedTable === "purchases" && <th>RUC</th>}
                    <th>Factura</th>
                    {expandedTable === "purchases" && (
                      <>
                        <th>Clave de acceso</th>
                        <th>Descripción</th>
                        <th>Subtotal</th>
                        <th>IVA</th>
                      </>
                    )}
                    <th>Total</th>
                    <th>Descargas</th>
                  </tr>
                </thead>
                <tbody>
                  {shownPurchases.map((row: any) => (
                    <tr key={row.id}>
                      <td>{new Date(row.issuedAt).toLocaleDateString("es-EC")}</td>
                      <td>
                        {row.issuerName}
                        {expandedTable !== "purchases" && <small>{row.issuerRuc}</small>}
                      </td>
                      {expandedTable === "purchases" && <td>{row.issuerRuc}</td>}
                      <td>{row.documentNumber}</td>
                      {expandedTable === "purchases" && (
                        <>
                          <td className="access-key-cell">
                            <code>{row.accessKey}</code>
                          </td>
                          <td className="table-description"><DescriptionPreview row={row} fallback="Factura recibida" /></td>
                          <td>{money(row.subtotalCents)}</td>
                          <td>{money(row.vatCents)}</td>
                        </>
                      )}
                      <td>
                        <b>{money(row.totalCents)}</b>
                      </td>
                      <td className="document-downloads">
                        <button onClick={() => setDocumentPreview({ kind: "purchase", row })}>
                          Ver factura
                        </button>
                        <button className="primary" onClick={() => download(`/cooperatives/${company.id}/expenses/${row.id}/pdf`, `compra-${row.documentNumber}.pdf`).catch((error) => setMessage(error.message))}>
                          Descargar PDF
                        </button>
                        <button onClick={() => download(`/cooperatives/${company.id}/expenses/${row.id}/xml`, `compra-${row.documentNumber}.xml`).catch((error) => setMessage(error.message))}>XML</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>

      {shownTestSales.length > 0 && <section className="panel testing-invoice-report"><div className="tablehead"><div><small>REPORTE NO CONTABLE</small><h2>Comprobantes de prueba {month ? monthNames[month - 1] : year}</h2></div><span>{shownTestSales.length} excluidos de totales, balance, IVA y proyección</span></div><div className="table-scroll"><table><thead><tr><th>Fecha</th><th>Comprobante</th><th>Cliente</th><th>Estado</th><th>Total referencial</th><th /></tr></thead><tbody>{shownTestSales.map((row: any) => <tr key={row.id}><td>{new Date(row.authorizedAt || row.createdAt).toLocaleDateString("es-EC")}</td><td>{documentNumber(row)}</td><td>{buyerName(row)}</td><td><span className="test-environment-badge">SRI PRUEBAS · AUTORIZADA</span></td><td>{money(row.totalCents)}</td><td><button onClick={() => setDocumentPreview({ kind: "sale", row })}>Ver factura</button></td></tr>)}</tbody></table></div></section>}

      {documentPreview && (() => {
        const row = documentPreview.row;
        const isSale = documentPreview.kind === "sale";
        const number = isSale ? documentNumber(row) : row.documentNumber;
        const date = isSale ? row.authorizedAt || row.createdAt : row.issuedAt;
        const description = invoiceDescription(row, isSale ? "Factura emitida" : "Factura recibida");
        const completeDetail = String(row.sriResponse?.rideDetail || row.description || description)
          .replace(/[\s\u00a0]+/g, " ")
          .trim();
        return (
          <div className="modalback" onMouseDown={(event) => event.target === event.currentTarget && setDocumentPreview(null)}>
            <article className="modal company-modal invoice-preview-modal">
              <button type="button" className="modalclose" onClick={() => setDocumentPreview(null)}>×</button>
              <small>{isSale ? `${row.environment === "TESTING" ? "SRI PRUEBAS · " : ""}FACTURA EMITIDA · VENTA` : "FACTURA RECIBIDA · COMPRA"}</small>
              <h2>{number || "Factura"}</h2>
              <div className="invoice-preview-grid">
                <div><span>Fecha</span><b>{date ? new Date(date).toLocaleDateString("es-EC") : "No disponible"}</b></div>
                <div><span>Estado</span><b>{isSale ? (row.status === "AUTHORIZED" ? row.environment === "TESTING" ? "Autorizada en pruebas · no contable" : "Autorizada" : row.status) : "Registrada"}</b></div>
                <div><span>{isSale ? "Cliente" : "Proveedor"}</span><b>{isSale ? buyerName(row) : row.issuerName}</b></div>
                <div><span>RUC / cédula</span><b>{isSale ? buyerIdentification(row) : row.issuerRuc}</b></div>
                <div className="wide"><span>Clave de acceso</span><code>{row.accessKey || "No disponible"}</code></div>
                <div><span>Subtotal</span><b>{money(row.subtotalCents)}</b></div>
                <div><span>IVA</span><b>{money(row.vatCents)}</b></div>
                <div><span>Total</span><b>{money(row.totalCents)}</b></div>
                <div className="wide invoice-preview-description"><span>Descripción</span><b>{description}</b></div>
                {completeDetail && completeDetail !== description && (
                  <div className="wide invoice-preview-detail"><span>Información completa</span><p>{completeDetail}</p></div>
                )}
              </div>
              <div className="modalactions invoice-preview-actions">
                {isSale ? (
                  <>
                    {row.hasRide && <button className="primary" onClick={() => download(`/cooperatives/${company.id}/invoices/${row.id}/pdf`, `factura-${number}.pdf`).catch((error) => setMessage(error.message))}>Descargar PDF</button>}
                    {row.hasXml && <button onClick={() => download(`/cooperatives/${company.id}/invoices/${row.id}/xml`, `factura-${number}.xml`).catch((error) => setMessage(error.message))}>Descargar XML</button>}
                  </>
                ) : (
                  <>
                    <button className="primary" onClick={() => download(`/cooperatives/${company.id}/expenses/${row.id}/pdf`, `compra-${number}.pdf`).catch((error) => setMessage(error.message))}>Descargar PDF</button>
                    <button onClick={() => download(`/cooperatives/${company.id}/expenses/${row.id}/xml`, `compra-${number}.xml`).catch((error) => setMessage(error.message))}>Descargar XML</button>
                  </>
                )}
                <button type="button" onClick={() => setDocumentPreview(null)}>Cerrar</button>
              </div>
            </article>
          </div>
        );
      })()}

      {modal === "signature" && (
        <div className="modalback" onMouseDown={(event) => event.target === event.currentTarget && setModal(null)}>
          <form ref={signatureForm} className="modal company-modal" onSubmit={saveSignature}>
            <button type="button" className="modalclose" onClick={() => setModal(null)}>
              ×
            </button>
            <small>FIRMA ELECTRÓNICA DE LA EMPRESA</small>
            <h2>{company.legalName}</h2>
            <p>La firma debe pertenecer al RUC {company.ruc}. Se valida identidad, contraseña, clave privada y vigencia antes de guardarla cifrada.</p>
            <div className="form-stack">
              <label>
                Archivo del certificado (.p12 o .pfx)
                <input
                  required
                  name="file"
                  type="file"
                  accept=".p12,.pfx,application/x-pkcs12"
                  onChange={() => {
                    setSignatureDetails(null);
                    setMessage("");
                  }}
                />
              </label>
              <label>
                Contraseña de la firma
                <input
                  required
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  onChange={() => {
                    setSignatureDetails(null);
                    setMessage("");
                  }}
                />
              </label>
            </div>
            <button type="button" className="validate-button" disabled={busy} onClick={validateSignature}>
              {busy ? "Validando…" : "Validar firma"}
            </button>
            {signatureDetails && (
              <div className="certificate-result">
                <b>Firma válida</b>
                <span>
                  <strong>Titular:</strong> {signatureDetails.subject}
                </span>
                <span>
                  <strong>Emisor:</strong> {signatureDetails.issuer}
                </span>
                <span>
                  <strong>Válida desde:</strong> {new Date(signatureDetails.validFrom).toLocaleDateString("es-EC")}
                </span>
                <span>
                  <strong>Caduca:</strong> {new Date(signatureDetails.expiresAt).toLocaleDateString("es-EC")}
                </span>
              </div>
            )}
            {message && <div className="error">{message}</div>}
            <div className="modalactions">
              <button type="button" className="secondary" onClick={() => setModal(null)}>
                Cancelar
              </button>
              <button className="primary" disabled={busy || !signatureDetails}>
                {busy ? "Guardando…" : "Guardar firma"}
              </button>
            </div>
          </form>
        </div>
      )}

      {modal === "emission" && (
        <div className="modalback" onMouseDown={(event) => event.target === event.currentTarget && setModal(null)}>
          <form
            className="modal company-modal"
            onSubmit={async (event) => {
              event.preventDefault();
              if (
                await run(
                  () =>
                    request(`/cooperatives/${company.id}/emission-config`, {
                      method: "PUT",
                      body: JSON.stringify(emission),
                    }),
                  "Configuración de emisión actualizada.",
                )
              )
                setModal(null);
            }}
          >
            <button type="button" className="modalclose" onClick={() => setModal(null)}>
              ×
            </button>
            <small>CONFIGURACIÓN DE EMISIÓN Y CONTACTO</small>
            <h2>{company.legalName}</h2>
            <p>El secuencial nunca puede retroceder ni reutilizar un número previamente registrado.</p>
            <div className="sequence-status">
              <div>
                <span>Configuración actual</span>
                <b>
                  {company.establishment}-{company.emissionPoint}-{String(company.nextSequence || 0).padStart(9, "0")}
                </b>
              </div>
              <div>
                <span>Próxima factura</span>
                <b>
                  {emission.establishment}-{emission.emissionPoint}-{String(emission.nextSequence || 0).padStart(9, "0")}
                </b>
              </div>
            </div>
            <div className="form-grid">
              <label>
                Establecimiento
                <input
                  required
                  pattern="[0-9]{3}"
                  maxLength={3}
                  value={emission.establishment}
                  onChange={(event) =>
                    setEmission({
                      ...emission,
                      establishment: event.target.value.replace(/\D/g, ""),
                    })
                  }
                />
                <button type="button" className="secondary" disabled={busy} onClick={lookupCustomerTaxpayer}>
                  Consultar identificación
                </button>
              </label>
              <label>
                Punto de emisión
                <input
                  required
                  pattern="[0-9]{3}"
                  maxLength={3}
                  value={emission.emissionPoint}
                  onChange={(event) =>
                    setEmission({
                      ...emission,
                      emissionPoint: event.target.value.replace(/\D/g, ""),
                    })
                  }
                />
              </label>
              <label>
                Próximo secuencial
                <input
                  required
                  type="number"
                  min="1"
                  value={emission.nextSequence}
                  onChange={(event) =>
                    setEmission({
                      ...emission,
                      nextSequence: Number(event.target.value),
                    })
                  }
                />
              </label>
              <label className="wide">
                Correo para comprobantes, alertas y notificaciones
                <input
                  required
                  type="email"
                  value={emission.email}
                  onChange={(event) =>
                    setEmission({ ...emission, email: event.target.value })
                  }
                  placeholder="empresa@gmail.com"
                />
              </label>
            </div>
            {message && <div className="error">{message}</div>}
            <div className="modalactions">
              <button type="button" className="secondary" onClick={() => setModal(null)}>
                Cancelar
              </button>
              <button className="primary" disabled={busy}>
                Validar y guardar
              </button>
            </div>
          </form>
        </div>
      )}

      {modal === "customer" && (
        <div className="modalback" onMouseDown={(event) => event.target === event.currentTarget && setModal(null)}>
          <form
            className="modal company-modal"
            onSubmit={async (event) => {
              event.preventDefault();
              const path = customerId ? `/cooperatives/${company.id}/customers/${customerId}` : `/cooperatives/${company.id}/customers`;
              const method = customerId ? "PUT" : "POST";
              if (await run(() => request(path, { method, body: JSON.stringify(customer) }), customerId ? "Cliente actualizado." : "Cliente registrado.")) setModal(null);
            }}
          >
            <button type="button" className="modalclose" onClick={() => setModal(null)}>
              ×
            </button>
            <small>CARTERA DE LA EMPRESA</small>
            <h2>{customerId ? "Editar cliente" : "Registrar cliente independiente"}</h2>
            <p>Este cliente quedará disponible como destinatario de las facturas emitidas por la empresa.</p>
            <div className="form-grid">
              <label>
                RUC o cédula
                <input
                  required
                  pattern="[0-9]{10}|[0-9]{13}"
                  value={customer.identification}
                  onChange={(event) =>
                    setCustomer({
                      ...customer,
                      identification: event.target.value.replace(/\D/g, ""),
                    })
                  }
                />
              </label>
              <label>
                Nombre o razón social
                <input required value={customer.legalName} onChange={(event) => setCustomer({ ...customer, legalName: event.target.value })} />
              </label>
              <label>
                Correo
                <input type="email" value={customer.email} onChange={(event) => setCustomer({ ...customer, email: event.target.value })} />
              </label>
              <label className="wide">
                Dirección
                <input value={customer.address} onChange={(event) => setCustomer({ ...customer, address: event.target.value })} />
              </label>
              <label className="checkline">
                <input type="checkbox" checked={customer.active} onChange={(event) => setCustomer({ ...customer, active: event.target.checked })} /> Cliente activo
              </label>
            </div>
            {message && <div className="error">{message}</div>}
            <div className="modalactions">
              <button type="button" className="secondary" onClick={() => setModal(null)}>
                Cancelar
              </button>
              <button className="primary" disabled={busy}>
                {customerId ? "Guardar cambios" : "Registrar cliente"}
              </button>
            </div>
          </form>
        </div>
      )}

      {modal === "invoice" && (
        <div className="modalback" onMouseDown={(event) => event.target === event.currentTarget && setModal(null)}>
          <form className="modal company-modal invoice-company-modal" onSubmit={submitInvoice}>
            <button type="button" className="modalclose" onClick={() => setModal(null)}>
              ×
            </button>
            <small>FACTURACIÓN DE LA EMPRESA</small>
            <h2>{editingRuleId ? "Editar facturación automática" : invoice.programmed ? "Programar facturación automática" : "Facturar a socios o clientes"}</h2>
            <p>Selecciona el destinatario y decide si la factura se emite ahora o se guarda como una regla automática.</p>
            <div className="form-grid">
              <label>
                Destinatario
                <select
                  value={invoice.buyerMode}
                  onChange={(event) =>
                    setInvoice({
                      ...invoice,
                      buyerMode: event.target.value,
                      buyerId: "",
                    })
                  }
                >
                  <option value="MEMBER">Socio / conductor</option>
                  <option value="CUSTOMER">Cliente independiente</option>
                  <option value="FINAL_CONSUMER">Consumidor final</option>
                </select>
              </label>
              {invoice.buyerMode !== "FINAL_CONSUMER" && (
                <><label className="wide">Buscar por nombre o identificación<input value={buyerSearch} onChange={(event) => setBuyerSearch(event.target.value)} placeholder="Escriba para buscar…" /></label><label className="wide">
                  Seleccione {buyerRows.length ? `(${buyerRows.length})` : ""}
                  <select required value={invoice.buyerId} onChange={(event) => setInvoice({ ...invoice, buyerId: event.target.value })}>
                    <option value="">Seleccione…</option>
                    {buyerRows.map((row: any) => (
                      <option value={row.id} key={row.id}>
                        {row.legalName} · {row.ruc || row.identification}
                      </option>
                    ))}
                  </select>
                </label></>
              )}
              <label className="wide">
                Descripción
                <input required value={invoice.description} onChange={(event) => setInvoice({ ...invoice, description: event.target.value })} />
              </label>
              <label>
                Subtotal
                <input type="number" min="0.01" step="0.01" required value={invoice.amount} onChange={(event) => setInvoice({ ...invoice, amount: event.target.value })} />
              </label>
              <label>
                IVA
                <select
                  value={invoice.vatBps}
                  onChange={(event) =>
                    setInvoice({
                      ...invoice,
                      vatBps: Number(event.target.value),
                    })
                  }
                >
                  <option value={0}>0%</option>
                  <option value={1500}>15%</option>
                </select>
              </label>
              <label>
                Ambiente
                <select value={invoice.environment} onChange={(event) => setInvoice({ ...invoice, environment: event.target.value })}>
                  <option value="TESTING">Pruebas</option>
                  <option value="PRODUCTION">Producción</option>
                </select>
              </label>
              <label className="checkline wide">
                <input type="checkbox" disabled={Boolean(editingRuleId)} checked={invoice.programmed} onChange={(event) => setInvoice({ ...invoice, programmed: event.target.checked })} /> Repetir automáticamente
              </label>
              {invoice.programmed && (
                <>
                  <label>
                    Hora
                    <input
                      type="time"
                      value={invoice.localTime}
                      onChange={(event) =>
                        setInvoice({
                          ...invoice,
                          localTime: event.target.value,
                        })
                      }
                    />
                  </label>
                  <div className="weekday-field wide">
                    <span>Días de emisión</span>
                    <div className="weekday-picker">
                      {["L", "M", "X", "J", "V", "S", "D"].map((name, index) => (
                        <button
                          type="button"
                          className={invoice.weekdays.includes(index + 1) ? "active" : ""}
                          key={name + index}
                          onClick={() =>
                            setInvoice({
                              ...invoice,
                              weekdays: invoice.weekdays.includes(index + 1) ? invoice.weekdays.filter((day) => day !== index + 1) : [...invoice.weekdays, index + 1],
                            })
                          }
                        >
                          {name}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
            {invoice.environment === "PRODUCTION" && (
              <div className="production-warning">
                <b>Emisión real</b>
                <span>La factura tendrá validez tributaria y será enviada al SRI.</span>
              </div>
            )}
            {message && <div className="error">{message}</div>}
            <div className="modalactions">
              <button type="button" className="secondary" onClick={() => setModal(null)}>
                Cancelar
              </button>
              <button className="primary" disabled={busy}>
                {editingRuleId ? "Guardar cambios" : invoice.programmed ? "Guardar programación" : "Crear factura"}
              </button>
            </div>
          </form>
        </div>
      )}

      {modal === "credentials" && (
        <div className="modalback" onMouseDown={(event) => event.target === event.currentTarget && !busy && setModal(null)}>
          <form
            className="modal company-modal"
            onSubmit={async (event) => {
              event.preventDefault();
              const ok = await run(async () => {
                try {
                  return await verifyAndSaveSriCredentials(request, `/cooperatives/${company.id}/sri-downloads`, credentials, setCredentialProgress);
                } finally {
                  setCredentialProgress("");
                }
              }, "Acceso al SRI verificado. Credencial cifrada y guardada.");
              if (ok) {
                setCredentials({ ...credentials, password: "" });
                setModal(null);
              }
            }}
          >
            <button type="button" className="modalclose" disabled={busy} onClick={() => setModal(null)}>
              ×
            </button>
            <small>CREDENCIALES SRI DE LA EMPRESA</small>
            <h2>Configurar acceso al SRI</h2>
            <p>Antes de guardar, el descargador abrirá una sesión nueva y comprobará el usuario y la clave directamente con el SRI.</p>
            <div className="form-stack">
              <label>
                Usuario SRI
                <input
                  required
                  value={credentials.username}
                  onChange={(event) =>
                    setCredentials({
                      ...credentials,
                      username: event.target.value,
                    })
                  }
                />
              </label>
              <label>
                Contraseña SRI
                <input
                  required
                  type="password"
                  minLength={8}
                  autoComplete="new-password"
                  value={credentials.password}
                  onChange={(event) =>
                    setCredentials({
                      ...credentials,
                      password: event.target.value,
                    })
                  }
                />
              </label>
            </div>
            <div className="credential-persistence">
              <p>Solo una credencial aceptada por el SRI se cifra y guarda. Si falla, la contraseña temporal se elimina y la credencial vigente no cambia.</p>
            </div>
            {credentialProgress && <div className="notice">{credentialProgress}</div>}
            {message && <div className="error">{message}</div>}
            <div className="modalactions">
              <button type="button" className="secondary" disabled={busy} onClick={() => setModal(null)}>
                Cancelar
              </button>
              <button className="primary" disabled={busy || credentials.password.length < 8}>
                {busy ? "Verificando con el SRI…" : "Verificar y guardar"}
              </button>
            </div>
          </form>
        </div>
      )}

      {modal === "job" && (
        <div className="modalback" onMouseDown={(event) => event.target === event.currentTarget && setModal(null)}>
          <form
            className="modal company-modal"
            onSubmit={async (event) => {
              event.preventDefault();
              if (
                await run(
                  () =>
                    request(`/cooperatives/${company.id}/sri-downloads/jobs`, {
                      method: "POST",
                      body: JSON.stringify(job),
                    }),
                  "Descarga enviada a Linux.",
                )
              )
                setModal(null);
            }}
          >
            <button type="button" className="modalclose" onClick={() => setModal(null)}>
              ×
            </button>
            <small>EJECUCIÓN MANUAL DE LA EMPRESA</small>
            <h2>{job.documentDirection === "ISSUED" ? "Descargar comprobantes emitidos" : "Descargar comprobantes recibidos"}</h2>
            <label>
              Zona
              <select
                value={job.documentDirection}
                onChange={(event) =>
                  setJob({
                    ...job,
                    documentDirection: event.target.value,
                    periodMode: event.target.value === "ISSUED" && job.periodMode === "YEAR" ? "MONTH" : job.periodMode,
                  })
                }
              >
                <option value="RECEIVED">Recibidos · Compras</option>
                <option value="ISSUED">Emitidos · Ventas</option>
              </select>
            </label>
            <label>
              Período
              <select value={job.periodMode} onChange={(event) => setJob({ ...job, periodMode: event.target.value })}>
                <option value="DAY">Un día</option>
                <option value="WEEK">Una semana</option>
                <option value="MONTH">Mes completo</option>
                {job.documentDirection === "RECEIVED" && <option value="YEAR">Año completo</option>}
              </select>
            </label>
            <label>
              Fecha de referencia
              <input required type="date" value={job.referenceDate} onChange={(event) => setJob({ ...job, referenceDate: event.target.value })} />
            </label>
            {job.documentDirection === "ISSUED" && <div className="year-warning">Emitidos se procesará día por día. El período máximo es un mes.</div>}
            {job.periodMode === "YEAR" && <div className="year-warning">Se consultarán los 12 meses del año y la ejecución continuará en segundo plano.</div>}
            {message && <div className="error">{message}</div>}
            <div className="modalactions">
              <button type="button" className="secondary" onClick={() => setModal(null)}>
                Cancelar
              </button>
              <button className="primary" disabled={busy}>
                Enviar a Linux
              </button>
            </div>
          </form>
        </div>
      )}

      {modal === "schedule" && (
        <div className="modalback" onMouseDown={(event) => event.target === event.currentTarget && setModal(null)}>
          <form
            className="modal company-modal"
            onSubmit={async (event) => {
              event.preventDefault();
              if (await run(() => request(`/cooperatives/${company.id}/sri-downloads/schedules/daily-defaults`, { method: "POST", body: JSON.stringify(dailySchedule) }), "Descargas diarias habilitadas.")) setModal(null);
            }}
          >
            <button type="button" className="modalclose" onClick={() => setModal(null)}>
              ×
            </button>
            <small>AUTOMATIZACIÓN TRIBUTARIA</small>
            <h2>Programar ambas zonas</h2>
            <p>El sistema consultará cada día las compras recibidas y las ventas emitidas, evitando duplicados por clave de acceso.</p>
            <div className="form-grid">
              <label>
                Hora de recibidos
                <input
                  required
                  type="time"
                  value={dailySchedule.receivedTime}
                  onChange={(event) =>
                    setDailySchedule({
                      ...dailySchedule,
                      receivedTime: event.target.value,
                    })
                  }
                />
              </label>
              <label>
                Hora de emitidos
                <input
                  required
                  type="time"
                  value={dailySchedule.issuedTime}
                  onChange={(event) =>
                    setDailySchedule({
                      ...dailySchedule,
                      issuedTime: event.target.value,
                    })
                  }
                />
              </label>
              <label>
                Zona horaria
                <select
                  value={dailySchedule.timezone}
                  onChange={(event) =>
                    setDailySchedule({
                      ...dailySchedule,
                      timezone: event.target.value,
                    })
                  }
                >
                  <option value="America/Guayaquil">Ecuador · Guayaquil</option>
                </select>
              </label>
            </div>
            <div className="schedule-summary">
              <b>Programación diaria</b>
              <span>
                Recibidos a las {dailySchedule.receivedTime} · Emitidos a las {dailySchedule.issuedTime}
              </span>
            </div>
            {message && <div className="error">{message}</div>}
            <div className="modalactions">
              <button type="button" className="secondary" onClick={() => setModal(null)}>
                Cancelar
              </button>
              <button className="primary" disabled={busy}>
                Guardar programación
              </button>
            </div>
          </form>
        </div>
      )}

      {modal === "imports" && (
        <div className="modalback" onMouseDown={(event) => event.target === event.currentTarget && setModal(null)}>
          <div className="modal company-modal import-company-modal">
            <button type="button" className="modalclose" onClick={() => setModal(null)}>
              ×
            </button>
            <small>CARGAR INFORMACIÓN DE LA EMPRESA</small>
            <h2>Importar compras y ventas</h2>
            <p>Selecciona el origen. Los archivos se validan contra el RUC de la empresa y no se crean duplicados.</p>
            <div className="tax-imports">
              <form
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (await upload(`/cooperatives/${company.id}/expenses/import`, importReceived, (result) => `${result.imported} compras importadas; ${result.duplicates} duplicadas.`)) setImportReceived(null);
                }}
              >
                <b>Reporte SRI recibido</b>
                <small>TXT o XML de compras</small>
                <input type="file" accept=".txt,.xml,text/plain,application/xml,text/xml" required onChange={(event) => setImportReceived(event.target.files?.[0] || null)} />
                <button className="primary" disabled={busy || !importReceived}>
                  Importar compras
                </button>
              </form>
              <form
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (await upload(`/cooperatives/${company.id}/invoices/import`, importIssued, (result) => `${result.imported} ventas importadas; ${result.duplicates} duplicadas.`)) setImportIssued(null);
                }}
              >
                <b>Reporte SRI emitido</b>
                <small>TXT o XML de ventas</small>
                <input type="file" accept=".txt,.xml,text/plain,application/xml,text/xml" required onChange={(event) => setImportIssued(event.target.files?.[0] || null)} />
                <button className="primary" disabled={busy || !importIssued}>
                  Importar ventas
                </button>
              </form>
              <form
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (await upload(`/cooperatives/${company.id}/manual-import`, manualFile, (result) => `${result.purchases} compras, ${result.sales} ventas y ${result.duplicates} duplicados.`)) setManualFile(null);
                }}
              >
                <b>Excel manual</b>
                <button type="button" className="secondary" onClick={() => download(`/cooperatives/${company.id}/manual-template.xlsx`, `plantilla-${company.ruc}.xlsx`).catch((error) => setMessage(error.message))}>
                  Descargar plantilla
                </button>
                <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required onChange={(event) => setManualFile(event.target.files?.[0] || null)} />
                <button className="primary" disabled={busy || !manualFile}>
                  Cargar Excel
                </button>
              </form>
            </div>
            {message && <div className={/importad|duplicad|compras|ventas/i.test(message) ? "notice" : "error"}>{message}</div>}
            <div className="modalactions">
              <button className="secondary" onClick={() => setModal(null)}>
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
