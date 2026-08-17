import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import "./navigation.css";
import "./forms.css";
import "./signature.css";
import "./lookup.css";
import "./reports.css";
import "./nalika.css";
import "./sri-downloads.css";
import "./sri-tax.css";
import "./company-tax.css";
import "./notification-settings.css";
import "./mobile-access.css";
import { CompanyTaxControlPage } from "./company-tax-control";
import { DriverDocumentTables } from "./driver-document-tables";
import { verifyAndSaveSriCredentials } from "./sri-credential-verification";
import { AdultVatRefundPage } from "./adult-vat-refund";
const API = "/api/v1";
const savedTheme = localStorage.getItem("theme") === "light" ? "light" : "dark";
document.documentElement.dataset.theme = savedTheme;
function idempotencyKey() {
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues)
    globalThis.crypto.getRandomValues(bytes);
  else
    for (let index = 0; index < bytes.length; index += 1)
      bytes[index] = Math.floor(Math.random() * 256);
  return `${Date.now()}-${Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("")}`;
}
async function call(path: string, options: RequestInit = {}) {
  const token = localStorage.getItem("token");
  const isForm = options.body instanceof FormData;
  const hasJsonBody = options.body !== undefined && !isForm;
  const res = await fetch(API + path, {
    ...options,
    headers: {
      ...(hasJsonBody ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });
  if (res.status === 401) {
    localStorage.removeItem("token");
    location.reload();
  }
  const raw = res.status === 204 ? "" : await res.text();
  let data: any = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      if (!res.ok)
        throw new Error(
          res.status >= 500
            ? "El servidor está temporalmente no disponible. Espere unos segundos y vuelva a intentar."
            : "El servidor devolvió una respuesta no válida.",
        );
      throw new Error("No se pudo interpretar la respuesta del servidor.");
    }
  }
  if (!res.ok) throw new Error(data?.message || "No se pudo completar la operación");
  return data;
}
async function downloadArtifact(
  invoiceId: string,
  kind: "AUTHORIZED_XML" | "RIDE_PDF",
) {
  const token = localStorage.getItem("token");
  const response = await fetch(
    `${API}/invoices/${invoiceId}/artifacts/${kind}`,
    { headers: token ? { Authorization: `Bearer ${token}` } : {} },
  );
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.message || "No se pudo descargar");
  }
  const disposition = response.headers.get("content-disposition") || "";
  const name =
    disposition.match(/filename="([^"]+)"/)?.[1] ||
    `factura.${kind === "RIDE_PDF" ? "pdf" : "xml"}`;
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}
type Tab =
  | "dashboard"
  | "cooperatives"
  | "cooperatives_b"
  | "adult_refund"
  | "drivers"
  | "tax"
  | "company_tax"
  | "invoices"
  | "reports"
  | "sri_downloads"
  | "alerts"
  | "settings";
type Theme = "dark" | "light";
function Login() {
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [error, setError] = useState("");
  return (
    <main className="login">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const x = await call("/auth/login", {
              method: "POST",
              body: JSON.stringify({ email, password }),
            });
            localStorage.setItem("token", x.token);
            location.reload();
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      >
        <div className="brand">AF</div>
        <h1>Auto Facturación</h1>
        <p>Acceso interno del despacho contable</p>
        <label>
          Correo
          <input
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            type="email"
          />
        </label>
        <label>
          Contraseña
          <input
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            type="password"
          />
        </label>
        {error && <div className="error">{error}</div>}
        <button>Ingresar</button>
      </form>
    </main>
  );
}
function App() {
  const params = new URLSearchParams(location.search);
  const [theme, setTheme] = useState<Theme>(() =>
    localStorage.getItem("theme") === "light" ? "light" : "dark",
  );
  const requested = params.get("view");
  const initial = (
    [
      "dashboard",
      "cooperatives",
      "cooperatives_b",
      "adult_refund",
      "drivers",
      "tax",
      "company_tax",
      "invoices",
      "reports",
      "sri_downloads",
      "alerts",
      "settings",
    ].includes(requested ?? "")
      ? requested
      : "dashboard"
  ) as Tab;
  const [tab, setTab] = useState<Tab>(initial),
    [sidebarCollapsed, setSidebarCollapsed] = useState(
      initial === "tax" || initial === "company_tax",
    ),
    [data, setData] = useState<any>(null),
    [selectedCooperativeId, setSelectedCooperativeId] = useState(
      params.get("cooperativeId") || "",
    ),
    [error, setError] = useState(""),
    [features, setFeatures] = useState({ vatRefundAdults: false });
  useEffect(() => {
    call("/features")
      .then(setFeatures)
      .catch(() => setFeatures({ vatRefundAdults: false }));
  }, []);
  async function load() {
    setError("");
    setData(null);
    try {
      const path =
        tab === "dashboard"
          ? "/dashboard"
          : tab === "reports"
            ? "/invoices"
            : tab === "sri_downloads"
              ? "/sri-downloads"
              : tab === "settings"
                ? "/notification-settings"
                : tab === "adult_refund"
                  ? "/vat-refund-adults"
                  : tab === "cooperatives_b"
                    ? "/cooperatives?category=B"
                    : tab === "cooperatives"
                      ? "/cooperatives?category=A"
                      : tab === "tax"
                        ? `/drivers/${params.get("driverId")}/tax-control`
                        : tab === "company_tax"
                          ? `/cooperatives/${params.get("cooperativeId")}/tax-control`
                          : tab === "drivers" && selectedCooperativeId
                            ? `/drivers?cooperativeId=${selectedCooperativeId}`
                            : `/${tab}`;
      setData(await call(path));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    load();
  }, [tab, selectedCooperativeId]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("theme", theme);
  }, [theme]);
  useEffect(() => {
    const handlePopState = () => {
      const params = new URLSearchParams(location.search);
      const requested = params.get("view");
      setTab(
        ([
          "dashboard",
          "cooperatives",
          "cooperatives_b",
          "adult_refund",
          "drivers",
          "tax",
          "company_tax",
          "invoices",
          "reports",
          "sri_downloads",
          "alerts",
          "settings",
        ].includes(requested ?? "")
          ? requested
          : "dashboard") as Tab,
      );
      setSelectedCooperativeId(params.get("cooperativeId") || "");
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);
  return (
    <div className={`shell${sidebarCollapsed ? " sidebar-collapsed" : ""}`}>
      <aside>
        <div className="logo">
          <b>AF</b>
          <span>
            Auto
            <br />
            Facturación
          </span>
        </div>
        <nav>
          {(
            [
              ["dashboard", "Resumen", "▦"],
              ["cooperatives", "Cooperativas A", "A"],
              ["cooperatives_b", "Cooperativas B", "B"],
              ...(features.vatRefundAdults
                ? [["adult_refund", "Devolución IVA · Adulto mayor", "AD"]]
                : []),
              ["drivers", "Todos los socios", "♙"],
              ["invoices", "Comprobantes de socios", "▤"],
              ["sri_downloads", "Descargas SRI", "SRI"],
              ["reports", "Reportes", "↗"],
              ["alerts", "Alertas", "!"],
              ["settings", "Notificaciones", "✉"],
            ] as [Tab, string, string][]
          ).map(([id, label, icon]) => (
            <a
              href={`?view=${id}`}
              className={tab === id ? "active" : ""}
              onClick={(e) => {
                e.preventDefault();
                history.pushState({}, "", `?view=${id}`);
                setData(null);
                setTab(id);
                setSelectedCooperativeId("");
              }}
              key={id}
            >
              <span className="nav-icon" aria-hidden="true">
                {icon}
              </span>
              <span>{label}</span>
            </a>
          ))}
        </nav>
        <button
          className="logout"
          onClick={async () => {
            await call("/auth/logout", { method: "POST" });
            localStorage.removeItem("token");
            location.reload();
          }}
        >
          Cerrar sesión
        </button>
      </aside>
      <main className="content">
        <header>
          <div className="header-main">
            <button
              className="sidebar-toggle"
              type="button"
              aria-expanded={!sidebarCollapsed}
              aria-label={
                sidebarCollapsed ? "Abrir menú lateral" : "Cerrar menú lateral"
              }
              onClick={() => setSidebarCollapsed((value) => !value)}
            >
              <span aria-hidden="true">☰</span>
              {sidebarCollapsed ? "Abrir menú" : "Cerrar menú"}
            </button>
            <div>
              <small>DESPACHO CONTABLE</small>
              <h1>
                {
                  {
                    dashboard: "Resumen operativo",
                    cooperatives: "Cooperativas A",
                    cooperatives_b: "Cooperativas B",
                    adult_refund: "Devolución de IVA · Adulto mayor",
                    drivers: "Socios",
                    tax: "Control tributario",
                    company_tax: "Control tributario de la empresa",
                    invoices: "Comprobantes",
                    sri_downloads: "Descargas automáticas del SRI",
                    reports: "Reportes y descargas",
                    alerts: "Alertas",
                    settings: "Configuración de notificaciones",
                  }[tab]
                }
              </h1>
            </div>
          </div>
          <div className="header-tools">
            <button
              className="theme-toggle"
              type="button"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              aria-label={`Cambiar a modo ${theme === "dark" ? "claro" : "oscuro"}`}
              title={`Cambiar a modo ${theme === "dark" ? "claro" : "oscuro"}`}
            >
              <span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span>
              {theme === "dark" ? "Claro" : "Oscuro"}
            </button>
            <span className="env production">
              <i /> SRI PRODUCCIÓN
            </span>
            <span className="account-chip">
              <b>AF</b>
              <span>
                Administración<small>Sistema activo</small>
              </span>
            </span>
          </div>
        </header>
        {error ? (
          <div className="error">{error}</div>
        ) : !data ? (
          <p>Cargando…</p>
        ) : tab === "dashboard" ? (
          <Dashboard d={data} />
        ) : tab === "cooperatives" || tab === "cooperatives_b" ? (
          <CooperativesPage
            rows={data}
            reload={load}
            category={tab === "cooperatives_b" ? "B" : "A"}
            viewDrivers={(id: string) => {
              history.pushState({}, "", `?view=drivers&cooperativeId=${id}`);
              setSelectedCooperativeId(id);
              setTab("drivers");
              setData(null);
            }}
          />
        ) : tab === "adult_refund" ? (
          <AdultVatRefundPage profiles={data} reload={load} />
        ) : tab === "drivers" ? (
          <DriversPage
            rows={data}
            reload={load}
            selectedCooperativeId={selectedCooperativeId}
          />
        ) : tab === "tax" ? (
          <TaxControlPage data={data} reload={load} />
        ) : tab === "company_tax" ? (
          <CompanyTaxControlPage data={data} reload={load} />
        ) : tab === "invoices" ? (
          <InvoicesPage rows={data} reload={load} />
        ) : tab === "sri_downloads" ? (
          <SriDownloadsPage data={data} reload={load} />
        ) : tab === "reports" ? (
          <ReportsPage rows={data} />
        ) : tab === "settings" ? (
          <NotificationSettingsPage data={data} reload={load} />
        ) : (
          <Table tab={tab} rows={data} />
        )}
      </main>
    </div>
  );
}
function NotificationSettingsPage({
  data,
  reload,
}: {
  data: any;
  reload: () => Promise<void>;
}) {
  const [form, setForm] = useState({
    smtpHost: data.smtpHost || "smtp.gmail.com",
    smtpPort: data.smtpPort || 465,
    smtpSecure: data.smtpSecure !== false,
    smtpUser: data.smtpUser || "",
    smtpPassword: "",
    fromName: data.fromName || "Auto Facturación",
    fromEmail: data.fromEmail || "",
    alertRecipients: (data.alertRecipients || []).join(", "),
    invoiceCopyRecipients: (data.invoiceCopyRecipients || []).join(", "),
    sendInvoiceEmails: data.sendInvoiceEmails !== false,
    sendAlertEmails: data.sendAlertEmails !== false,
    notifyExecutionFailures: data.notifyExecutionFailures !== false,
    notifySignatureExpiry: data.notifySignatureExpiry !== false,
    signatureExpiryDays: data.signatureExpiryDays || 30,
    includeTechnicalDetails: Boolean(data.includeTechnicalDetails),
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const emails = (value: string) =>
    value
      .split(",")
      .map((email) => email.trim())
      .filter(Boolean);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      await call("/notification-settings", {
        method: "PUT",
        body: JSON.stringify({
          ...form,
          smtpPort: Number(form.smtpPort),
          signatureExpiryDays: Number(form.signatureExpiryDays),
          alertRecipients: emails(form.alertRecipients),
          invoiceCopyRecipients: emails(form.invoiceCopyRecipients),
        }),
      });
      setForm((current) => ({ ...current, smtpPassword: "" }));
      setMessage("Configuración guardada y clave cifrada correctamente.");
      await reload();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function test() {
    setBusy(true);
    setMessage("");
    try {
      const result = await call("/notification-settings/test", {
        method: "POST",
        body: JSON.stringify({ recipient: emails(form.alertRecipients)[0] }),
      });
      setMessage(
        `Correo de prueba enviado a ${result.deliveredTo.join(", ")}.`,
      );
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="notification-settings-page">
      <section className="panel notification-intro">
        <div>
          <small>GMAIL · SMTP CIFRADO</small>
          <h2>Centro de notificaciones</h2>
          <p>
            Entrega facturas con XML y RIDE, informa fallos operativos y avisa
            antes de que caduquen las firmas electrónicas.
          </p>
        </div>
        <span className={data.configured ? "mail-status ready" : "mail-status"}>
          {data.configured ? "Configurado" : "Pendiente"}
        </span>
      </section>
      <form className="panel notification-form" onSubmit={save}>
        <div className="settings-section">
          <h3>Cuenta de envío</h3>
          <p>
            Para Gmail utilice una clave de aplicación; la contraseña normal de
            la cuenta no funciona.
          </p>
          <div className="form-grid">
            <label>
              Servidor SMTP
              <input
                required
                value={form.smtpHost}
                onChange={(e) => setForm({ ...form, smtpHost: e.target.value })}
              />
            </label>
            <label>
              Puerto
              <input
                required
                type="number"
                min="1"
                max="65535"
                value={form.smtpPort}
                onChange={(e) =>
                  setForm({ ...form, smtpPort: Number(e.target.value) })
                }
              />
            </label>
            <label>
              Correo Gmail
              <input
                required
                type="email"
                value={form.smtpUser}
                onChange={(e) => setForm({ ...form, smtpUser: e.target.value })}
              />
            </label>
            <label>
              Clave de aplicación
              <input
                type="password"
                value={form.smtpPassword}
                onChange={(e) =>
                  setForm({ ...form, smtpPassword: e.target.value })
                }
                placeholder={
                  data.hasPassword
                    ? "Guardada · dejar vacío para conservar"
                    : "16 caracteres de Google"
                }
              />
            </label>
            <label>
              Nombre del remitente
              <input
                required
                value={form.fromName}
                onChange={(e) => setForm({ ...form, fromName: e.target.value })}
              />
            </label>
            <label>
              Correo remitente
              <input
                type="email"
                value={form.fromEmail}
                onChange={(e) =>
                  setForm({ ...form, fromEmail: e.target.value })
                }
                placeholder="Igual al correo Gmail"
              />
            </label>
          </div>
          <label className="setting-check">
            <input
              type="checkbox"
              checked={form.smtpSecure}
              onChange={(e) =>
                setForm({ ...form, smtpSecure: e.target.checked })
              }
            />
            <span>Conexión SMTP segura SSL/TLS</span>
          </label>
        </div>
        <div className="settings-section">
          <h3>Destinatarios</h3>
          <div className="form-grid">
            <label>
              Alertas administrativas
              <textarea
                rows={3}
                value={form.alertRecipients}
                onChange={(e) =>
                  setForm({ ...form, alertRecipients: e.target.value })
                }
                placeholder="administracion@dominio.com, soporte@dominio.com"
              />
              <small>Separe varios correos con comas.</small>
            </label>
            <label>
              Copias de facturas
              <textarea
                rows={3}
                value={form.invoiceCopyRecipients}
                onChange={(e) =>
                  setForm({ ...form, invoiceCopyRecipients: e.target.value })
                }
                placeholder="archivo@dominio.com"
              />
              <small>
                El cliente recibe el original; estos correos reciben copia
                oculta.
              </small>
            </label>
          </div>
        </div>
        <div className="settings-section">
          <h3>Eventos automáticos</h3>
          <div className="settings-switches">
            <label className="setting-check">
              <input
                type="checkbox"
                checked={form.sendInvoiceEmails}
                onChange={(e) =>
                  setForm({ ...form, sendInvoiceEmails: e.target.checked })
                }
              />
              <span>
                <b>Facturas autorizadas</b>
                <small>XML, PDF RIDE, ambiente y clave de acceso.</small>
              </span>
            </label>
            <label className="setting-check">
              <input
                type="checkbox"
                checked={form.sendAlertEmails}
                onChange={(e) =>
                  setForm({ ...form, sendAlertEmails: e.target.checked })
                }
              />
              <span>
                <b>Alertas del sistema</b>
                <small>Notifica las alertas nuevas del panel.</small>
              </span>
            </label>
            <label className="setting-check">
              <input
                type="checkbox"
                checked={form.notifyExecutionFailures}
                onChange={(e) =>
                  setForm({
                    ...form,
                    notifyExecutionFailures: e.target.checked,
                  })
                }
              />
              <span>
                <b>Fallos de ejecución</b>
                <small>Facturación programada y descargas del SRI.</small>
              </span>
            </label>
            <label className="setting-check">
              <input
                type="checkbox"
                checked={form.notifySignatureExpiry}
                onChange={(e) =>
                  setForm({ ...form, notifySignatureExpiry: e.target.checked })
                }
              />
              <span>
                <b>Vencimiento de firmas</b>
                <small>Avisa con anticipación y al caducar.</small>
              </span>
            </label>
          </div>
          <div className="form-grid compact">
            <label>
              Días de anticipación
              <input
                type="number"
                min="1"
                max="365"
                value={form.signatureExpiryDays}
                onChange={(e) =>
                  setForm({
                    ...form,
                    signatureExpiryDays: Number(e.target.value),
                  })
                }
              />
            </label>
            <label className="setting-check technical">
              <input
                type="checkbox"
                checked={form.includeTechnicalDetails}
                onChange={(e) =>
                  setForm({
                    ...form,
                    includeTechnicalDetails: e.target.checked,
                  })
                }
              />
              <span>Incluir detalle técnico en alertas</span>
            </label>
          </div>
        </div>
        {message && (
          <div
            className={
              message.includes("correctamente") || message.includes("enviado")
                ? "notice"
                : "error"
            }
          >
            {message}
          </div>
        )}
        <div className="notification-actions">
          <button
            type="button"
            disabled={busy || !data.configured}
            onClick={test}
          >
            Enviar correo de prueba
          </button>
          <button className="primary" disabled={busy}>
            {busy ? "Procesando…" : "Guardar configuración"}
          </button>
        </div>
      </form>
    </div>
  );
}
function Dashboard({ d }: { d: any }) {
  const cards = [
    ["Cooperativas", d.cooperatives],
    ["Socios activos", d.activeDrivers],
    ["Alertas abiertas", d.openAlerts],
    ["Firmas por vencer", d.expiringSignatures],
  ];
  const history = Array.isArray(d.billingHistory) ? d.billingHistory : [];
  const historyMax = Math.max(
    1,
    ...history.map((item: any) => item.totalCents ?? 0),
  );
  return (
    <>
      <section className="cards">
        {cards.map(([x, n]) => (
          <article key={String(x)}>
            <span>{x}</span>
            <strong>{n}</strong>
          </article>
        ))}
      </section>
      <section className="schedule-metrics">
        <article>
          <span>Facturas programadas hoy</span>
          <b>{d.scheduling?.today ?? 0}</b>
          <small>Según días activos</small>
        </article>
        <article>
          <span>Esta semana</span>
          <b>{d.scheduling?.week ?? 0}</b>
          <small>Próximos 7 días</small>
        </article>
        <article>
          <span>Este mes</span>
          <b>{d.scheduling?.month ?? 0}</b>
          <small>Hasta fin de mes</small>
        </article>
        <article>
          <span>Programaciones activas</span>
          <b>{d.scheduling?.activeRules ?? 0}</b>
          <small>Repetición semanal</small>
        </article>
        <article>
          <span>Facturado este mes</span>
          <b>${((d.monthActivity?.totalCents ?? 0) / 100).toFixed(2)}</b>
          <small>{d.monthActivity?.count ?? 0} comprobantes</small>
        </article>
      </section>
      <section className="panel billing-trend">
        <div className="trend-heading">
          <div>
            <h2>Facturación autorizada</h2>
            <p>Importes por fecha real de autorización SRI · últimos 6 meses</p>
          </div>
          <span>USD</span>
        </div>
        <div className="billing-bars">
          {history.map((item: any) => (
            <article key={item.month}>
              <strong>
                $
                {((item.totalCents ?? 0) / 100).toLocaleString("es-EC", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </strong>
              <div className="bar-track">
                <i
                  style={{
                    height: `${item.totalCents ? Math.max(8, (item.totalCents / historyMax) * 100) : 2}%`,
                  }}
                />
              </div>
              <b>{item.label}</b>
              <small>
                {item.count} {item.count === 1 ? "factura" : "facturas"}
              </small>
            </article>
          ))}
        </div>
      </section>
      <section className="panel">
        <h2>Estado de comprobantes</h2>
        <div className="statusgrid">
          {Object.entries(d.invoices).length ? (
            Object.entries(d.invoices).map(([s, n]) => (
              <div key={s}>
                <b>{String(n)}</b>
                <span>{s}</span>
              </div>
            ))
          ) : (
            <p>Aún no existen comprobantes.</p>
          )}
        </div>
      </section>
      <section className="notice">
        <b>Integración protegida</b>
        <span>
          Integración directa con el SRI en producción. Cada emisión genera XML
          autorizado, RIDE y registro de auditoría.
        </span>
      </section>
    </>
  );
}
function CooperativesPage({
  rows,
  reload,
  viewDrivers,
  category,
}: {
  rows: any[];
  reload: () => Promise<void>;
  viewDrivers: (cooperativeId: string) => void;
  category: "A" | "B";
}) {
  const empty = {
    ruc: "",
    legalName: "",
    email: "",
    address: "",
    defaultDescription: "Servicio de transporte",
    defaultVatBps: 0,
  };
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [consulted, setConsulted] = useState(false),
    [taxData, setTaxData] = useState<any>(null),
    [message, setMessage] = useState(""),
    [form, setForm] = useState(empty),
    [scheduleFor, setScheduleFor] = useState<any>(null),
    [schedule, setSchedule] = useState({
      weekdays: [1, 2, 3, 4, 5] as number[],
      localTime: "08:00",
      amount: "5.00",
      vatBps: 0,
      description: "Servicio de transporte",
      environment: "TESTING",
      buyerMode: "COOPERATIVE",
      repeatWeekly: true,
      active: false,
      confirmProduction: false,
    }),
    [cooperativePage, setCooperativePage] = useState(1),
    [cooperativePageSize, setCooperativePageSize] = useState(10);
  const cooperativePages = Math.max(
      1,
      Math.ceil(rows.length / cooperativePageSize),
    ),
    cooperativeCurrent = Math.min(cooperativePage, cooperativePages),
    cooperativeRows = rows.slice(
      (cooperativeCurrent - 1) * cooperativePageSize,
      cooperativeCurrent * cooperativePageSize,
    );
  const dayNames = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
  function openSchedule(row: any) {
    const rule = row.rule;
    setScheduleFor(row);
    setMessage("");
    setSchedule({
      weekdays: rule?.weekdays ?? [1, 2, 3, 4, 5],
      localTime: rule?.localTime ?? "08:00",
      amount: rule ? (rule.amountCents / 100).toFixed(2) : "5.00",
      vatBps: rule?.vatBps ?? row.defaultVatBps ?? 0,
      description:
        rule?.description ?? row.defaultDescription ?? "Servicio de transporte",
      environment: rule?.environment ?? "TESTING",
      buyerMode: rule?.buyerMode ?? "COOPERATIVE",
      repeatWeekly: rule?.repeatWeekly ?? true,
      active: rule?.active ?? false,
      confirmProduction: false,
    });
  }
  async function saveSchedule(e: React.FormEvent) {
    e.preventDefault();
    const cents = Math.round(Number(schedule.amount) * 100);
    if (!Number.isFinite(cents) || cents <= 0)
      return setMessage("Ingresa un importe válido.");
    setBusy(true);
    setMessage("");
    try {
      await call(`/cooperatives/${scheduleFor.id}/billing-rule`, {
        method: "PUT",
        headers:
          schedule.active &&
          schedule.environment === "PRODUCTION" &&
          schedule.confirmProduction
            ? { "X-Confirm-Production": "true" }
            : {},
        body: JSON.stringify({
          weekdays: schedule.weekdays,
          localTime: schedule.localTime,
          amountCents: cents,
          vatBps: schedule.vatBps,
          description: schedule.description,
          environment: schedule.environment,
          buyerMode: schedule.buyerMode,
          repeatWeekly: schedule.repeatWeekly,
          active: schedule.active,
        }),
      });
      setScheduleFor(null);
      await reload();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function changeEnvironment(
    row: any,
    environment: "TESTING" | "PRODUCTION",
  ) {
    if (!row.rule) {
      openSchedule(row);
      setMessage("Primero guarda la programación de esta cooperativa.");
      return;
    }
    if (row.rule.environment === environment) return;
    if (
      environment === "PRODUCTION" &&
      !window.confirm(
        "¿Confirmas el cambio a SRI PRODUCCIÓN? Las próximas facturas serán reales y tendrán validez tributaria.",
      )
    )
      return;
    setBusy(true);
    setMessage("");
    try {
      await call(`/cooperatives/${row.id}/billing-rule`, {
        method: "PUT",
        headers:
          environment === "PRODUCTION" && row.rule.active
            ? { "X-Confirm-Production": "true" }
            : {},
        body: JSON.stringify({
          weekdays: row.rule.weekdays,
          localTime: row.rule.localTime,
          amountCents: row.rule.amountCents,
          vatBps: row.rule.vatBps,
          description: row.rule.description,
          environment,
          buyerMode: row.rule.buyerMode ?? "COOPERATIVE",
          repeatWeekly: row.rule.repeatWeekly ?? true,
          active: row.rule.active,
        }),
      });
      await reload();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function lookup() {
    setBusy(true);
    setMessage("");
    setConsulted(false);
    try {
      const result = await call(`/taxpayers/${form.ruc}`);
      setForm({
        ...form,
        legalName: result.legalName || "",
        email: result.email || form.email,
        address: result.address || "",
      });
      setTaxData(result);
      setConsulted(true);
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!consulted) {
      setMessage("Consulta y verifica el RUC antes de guardar.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const item = await call("/cooperatives", {
        method: "POST",
        body: JSON.stringify({ ...form, category }),
      });
      await call(`/cooperatives/${item.id}/validate`, { method: "POST" });
      setOpen(false);
      setForm(empty);
      setTaxData(null);
      setConsulted(false);
      await reload();
    } catch (e) {
      setMessage((e as Error).message);
      await reload();
    } finally {
      setBusy(false);
    }
  }
  async function validate(id: string) {
    setBusy(true);
    setMessage("");
    try {
      await call(`/cooperatives/${id}/validate`, { method: "POST" });
      await reload();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="actions">
        <p>Administra las Cooperativas {category} y sus socios.</p>
        <button className="primary" onClick={() => setOpen(!open)}>
          {open ? "Cancelar" : `Nueva Cooperativa ${category}`}
        </button>
      </div>
      {message && <div className="error">{message}</div>}
      {open && (
        <form className="panel entity-form" onSubmit={submit}>
          <h2>Nueva Cooperativa {category}</h2>
          <div className="lookup-row">
            <label>
              RUC
              <input
                required
                pattern="[0-9]{13}"
                value={form.ruc}
                onChange={(e) => {
                  setForm({ ...form, ruc: e.target.value });
                  setConsulted(false);
                  setTaxData(null);
                }}
              />
            </label>
            <button
              type="button"
              className="secondary"
              disabled={busy || form.ruc.length !== 13}
              onClick={lookup}
            >
              {busy ? "Consultando…" : "Consultar RUC"}
            </button>
          </div>
          {taxData && (
            <div
              className={
                taxData.active ? "lookup-result ok" : "lookup-result bad"
              }
            >
              <b>{taxData.status}</b>
              <span>{taxData.activity || "Actividad no informada"}</span>
              <small>Fuente: {taxData.source || "SRI"}</small>
            </div>
          )}
          <div className="form-grid">
            <label>
              Razón social
              <input
                required
                readOnly={consulted}
                value={form.legalName}
                onChange={(e) =>
                  setForm({ ...form, legalName: e.target.value })
                }
              />
            </label>
            <label>
              Correo receptor
              <input
                required
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </label>
            <label>
              Dirección
              <input
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
              />
            </label>
            <label className="wide">
              Descripción predeterminada
              <input
                required
                value={form.defaultDescription}
                onChange={(e) =>
                  setForm({ ...form, defaultDescription: e.target.value })
                }
              />
            </label>
            <label>
              IVA
              <select
                value={form.defaultVatBps}
                onChange={(e) =>
                  setForm({ ...form, defaultVatBps: Number(e.target.value) })
                }
              >
                <option value={0}>0%</option>
                <option value={1500}>15%</option>
              </select>
            </label>
          </div>
          <button
            className="primary"
            disabled={busy || !consulted || !taxData?.active}
          >
            {busy ? "Guardando…" : "Guardar cooperativa"}
          </button>
        </form>
      )}
      <section className="panel">
        <div className="tablehead">
          <h2>
            {rows.length} Cooperativas {category}
          </h2>
          <span>Datos consultados en SRI</span>
        </div>
        <table>
          <thead>
            <tr>
              <th>Razón social</th>
              <th>RUC</th>
              <th>Socios</th>
              <th>Acción</th>
              <th>Estado</th>
              <th>Configuración</th>
            </tr>
          </thead>
          <tbody>
            {cooperativeRows.map((r) => (
              <tr key={r.id}>
                <td>{r.legalName}</td>
                <td>{r.ruc}</td>
                <td>{r._count?.drivers ?? 0}</td>
                <td className="company-actions-cell">
                  <div className="company-row-actions">
                    {!r.signatures?.[0] && (
                      <CompanySignatureAction cooperative={r} reload={reload} />
                    )}
                    <button
                      className="company-action-button edit"
                      onClick={() => {
                        history.pushState(
                          {},
                          "",
                          `?view=company_tax&cooperativeId=${r.id}&action=emission`,
                        );
                        location.reload();
                      }}
                    >
                      Editar
                    </button>
                    <button
                      className="company-action-button invoice"
                      onClick={() => {
                        history.pushState(
                          {},
                          "",
                          `?view=company_tax&cooperativeId=${r.id}&action=invoice`,
                        );
                        location.reload();
                      }}
                    >
                      Facturar
                    </button>
                    <button
                      className="company-action-button tax"
                      onClick={() => {
                        history.pushState(
                          {},
                          "",
                          `?view=company_tax&cooperativeId=${r.id}`,
                        );
                        location.reload();
                      }}
                    >
                      Control tributario
                    </button>
                    <button
                      className="company-action-button members"
                      onClick={() => viewDrivers(r.id)}
                    >
                      Ver socios
                    </button>
                  </div>
                </td>
                <td className="company-status-cell">
                  <Badge s={r.status} />
                </td>
                <td className="company-config-cell">
                  <details className="company-config-menu">
                    <summary>Configuración</summary>
                    <div className="company-config-popover">
                      <div className="mobile-access-row">
                        <div className="company-config-meta">
                          <small>Correo y acceso empresarial</small>
                          <span>{r.email || "Sin correo registrado"}</span>
                        </div>
                        <CompanyInvitationAction cooperative={r} reload={reload} />
                      </div>
                      {r.signatures?.[0] && (
                        <CompanySignatureAction
                          cooperative={r}
                          reload={reload}
                        />
                      )}
                      {category === "B" && (
                        <CooperativeBIssuer cooperative={r} reload={reload} />
                      )}
                    </div>
                  </details>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && (
          <div className="empty">
            Crea la primera cooperativa para continuar.
          </div>
        )}
        <div className="pagination">
          <label>
            Por página{" "}
            <select
              value={cooperativePageSize}
              onChange={(e) => {
                setCooperativePageSize(Number(e.target.value));
                setCooperativePage(1);
              }}
            >
              <option>10</option>
              <option>25</option>
              <option>50</option>
            </select>
          </label>
          <button
            disabled={cooperativeCurrent <= 1}
            onClick={() => setCooperativePage(cooperativeCurrent - 1)}
          >
            ← Anterior
          </button>
          <span>
            Página {cooperativeCurrent} de {cooperativePages}
          </span>
          <button
            disabled={cooperativeCurrent >= cooperativePages}
            onClick={() => setCooperativePage(cooperativeCurrent + 1)}
          >
            Siguiente →
          </button>
        </div>
      </section>
      {scheduleFor && (
        <div
          className="modalback"
          onMouseDown={(e) =>
            e.target === e.currentTarget && setScheduleFor(null)
          }
        >
          <form className="modal schedule-modal" onSubmit={saveSchedule}>
            <button
              type="button"
              className="modalclose"
              onClick={() => setScheduleFor(null)}
            >
              ×
            </button>
            <small>
              FACTURACIÓN AUTOMÁTICA ·{" "}
              {schedule.environment === "PRODUCTION"
                ? "SRI PRODUCCIÓN"
                : "SRI PRUEBAS"}
            </small>
            <h2>{scheduleFor.legalName}</h2>
            <p>
              Se emitirá una factura para cada socio activo y con firma vigente.
            </p>
            <label>Días de emisión</label>
            <button
              type="button"
              className="today-button"
              onClick={() => {
                const ec = new Date(Date.now() - 5 * 3600_000);
                const today = ec.getUTCDay() || 7;
                setSchedule({ ...schedule, weekdays: [today] });
              }}
            >
              Seleccionar hoy (hora de Ecuador)
            </button>
            <div className="day-picker">
              {dayNames.map((name, index) => {
                const day = index + 1;
                return (
                  <button
                    type="button"
                    key={day}
                    className={
                      schedule.weekdays.includes(day) ? "selected" : ""
                    }
                    onClick={() =>
                      setSchedule({
                        ...schedule,
                        weekdays: schedule.weekdays.includes(day)
                          ? schedule.weekdays.filter((d) => d !== day)
                          : [...schedule.weekdays, day].sort(),
                      })
                    }
                  >
                    {name}
                  </button>
                );
              })}
            </div>
            <div className="form-grid">
              <label>
                Facturar a
                <select
                  value={schedule.buyerMode}
                  onChange={(e) =>
                    setSchedule({ ...schedule, buyerMode: e.target.value })
                  }
                >
                  <option value="COOPERATIVE">{scheduleFor.legalName}</option>
                  <option value="FINAL_CONSUMER">CONSUMIDOR FINAL</option>
                </select>
              </label>
              <label>
                Ambiente SRI
                <select
                  value={schedule.environment}
                  onChange={(e) =>
                    setSchedule({
                      ...schedule,
                      environment: e.target.value,
                      confirmProduction: false,
                    })
                  }
                >
                  <option value="TESTING">
                    Pruebas (sin validez tributaria)
                  </option>
                  <option value="PRODUCTION">Producción (factura real)</option>
                </select>
              </label>
              <label>
                Hora de Ecuador
                <input
                  type="time"
                  required
                  value={schedule.localTime}
                  onChange={(e) =>
                    setSchedule({ ...schedule, localTime: e.target.value })
                  }
                />
              </label>
              <label>
                Importe sin IVA ($)
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={schedule.amount}
                  onChange={(e) =>
                    setSchedule({ ...schedule, amount: e.target.value })
                  }
                />
              </label>
              <label>
                IVA
                <select
                  value={schedule.vatBps}
                  onChange={(e) =>
                    setSchedule({ ...schedule, vatBps: Number(e.target.value) })
                  }
                >
                  <option value={0}>0%</option>
                  <option value={1500}>15%</option>
                </select>
              </label>
              <label className="wide">
                Descripción
                <input
                  required
                  value={schedule.description}
                  onChange={(e) =>
                    setSchedule({ ...schedule, description: e.target.value })
                  }
                />
              </label>
            </div>
            <label className="checkline">
              <input
                type="checkbox"
                checked={schedule.repeatWeekly}
                onChange={(e) =>
                  setSchedule({
                    ...schedule,
                    repeatWeekly: e.target.checked,
                    active: e.target.checked ? schedule.active : false,
                  })
                }
              />{" "}
              Repetir automáticamente todas las semanas en los días
              seleccionados
            </label>
            <label className="checkline">
              <input
                type="checkbox"
                checked={schedule.active}
                onChange={(e) =>
                  setSchedule({
                    ...schedule,
                    active: e.target.checked,
                    confirmProduction: false,
                  })
                }
              />{" "}
              Activar programación automática
            </label>
            {schedule.active && schedule.environment === "PRODUCTION" && (
              <label className="production-confirm">
                <input
                  type="checkbox"
                  required
                  checked={schedule.confirmProduction}
                  onChange={(e) =>
                    setSchedule({
                      ...schedule,
                      confirmProduction: e.target.checked,
                    })
                  }
                />{" "}
                Confirmo que se emitirán facturas reales con validez tributaria
                en producción.
              </label>
            )}
            {schedule.environment === "TESTING" && (
              <div className="testing-notice">
                <b>AMBIENTE DE PRUEBAS</b>
                <span>
                  Los comprobantes se enviarán a los web services de pruebas del
                  SRI y no tendrán validez tributaria.
                </span>
              </div>
            )}
            <div className="schedule-summary">
              <b>
                {schedule.active
                  ? `ACTIVA · SEMANAL · ${schedule.environment === "PRODUCTION" ? "PRODUCCIÓN" : "PRUEBAS"}`
                  : "GUARDADA EN PAUSA"}
              </b>
              <span>
                Cliente:{" "}
                {schedule.buyerMode === "FINAL_CONSUMER"
                  ? "CONSUMIDOR FINAL · 9999999999999"
                  : scheduleFor.legalName}
              </span>
              <span>
                Se repetirá cada semana:{" "}
                {schedule.weekdays.map((d) => dayNames[d - 1]).join(", ")} ·{" "}
                {schedule.localTime} · America/Guayaquil
              </span>
              {schedule.active &&
                schedule.weekdays.length > 0 &&
                (() => {
                  const next = nextScheduledDate({
                    active: true,
                    weekdays: schedule.weekdays,
                    localTime: schedule.localTime,
                  });
                  return (
                    <strong className="next-preview">
                      Próxima ejecución:{" "}
                      {next?.toLocaleString("es-EC", {
                        timeZone: "America/Guayaquil",
                        weekday: "long",
                        day: "2-digit",
                        month: "long",
                        year: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </strong>
                  );
                })()}
              {schedule.active &&
                (() => {
                  const ec = new Date(Date.now() - 5 * 3600_000);
                  const today = ec.getUTCDay() || 7;
                  const [hour, minute] = schedule.localTime
                    .split(":")
                    .map(Number);
                  const passed =
                    hour * 60 + minute <=
                    ec.getUTCHours() * 60 + ec.getUTCMinutes();
                  return schedule.weekdays.includes(today) && passed ? (
                    <em className="time-warning">
                      La hora de hoy ya pasó. Selecciona una hora posterior para
                      ejecutarla hoy; de lo contrario será el mismo día de la
                      próxima semana.
                    </em>
                  ) : null;
                })()}
            </div>
            <div className="modalactions">
              <button
                type="button"
                className="secondary"
                onClick={() => setScheduleFor(null)}
              >
                Cancelar
              </button>
              <button
                className="primary"
                disabled={
                  busy ||
                  !schedule.weekdays.length ||
                  (schedule.active && !schedule.repeatWeekly) ||
                  (schedule.active &&
                    schedule.environment === "PRODUCTION" &&
                    !schedule.confirmProduction)
                }
              >
                {busy
                  ? "Guardando…"
                  : schedule.active
                    ? "Guardar repetición semanal"
                    : "Guardar en pausa"}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
function CooperativeBIssuer({
  cooperative,
  reload,
}: {
  cooperative: any;
  reload: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [members, setMembers] = useState<any[]>([]),
    [configForm, setConfigForm] = useState({
      establishment: cooperative.establishment,
      emissionPoint: cooperative.emissionPoint,
      nextSequence: cooperative.nextSequence,
    }),
    [invoice, setInvoice] = useState({
      memberId: "",
      description: "Servicio de transporte",
      amount: "1.00",
      vatBps: 0,
      environment: "TESTING",
    });
  async function show() {
    setOpen(true);
    setMessage("");
    try {
      setMembers(await call(`/drivers?cooperativeId=${cooperative.id}`));
    } catch (error) {
      setMessage((error as Error).message);
    }
  }
  async function saveConfig(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await call(`/cooperatives/${cooperative.id}/emission-config`, {
        method: "PUT",
        body: JSON.stringify({
          ...configForm,
          nextSequence: Number(configForm.nextSequence),
        }),
      });
      setMessage("Configuración de emisión guardada.");
      await reload();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function uploadSignature(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      await call(`/cooperatives/${cooperative.id}/signatures`, {
        method: "POST",
        body: new FormData(event.currentTarget),
      });
      setMessage("Firma electrónica de la Cooperativa B guardada.");
      event.currentTarget.reset();
      await reload();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function issue(event: React.FormEvent) {
    event.preventDefault();
    if (
      invoice.environment === "PRODUCTION" &&
      !window.confirm(
        "Se emitirá una factura REAL desde la Cooperativa B hacia el socio. ¿Continuar?",
      )
    )
      return;
    setBusy(true);
    try {
      const result = await call(
        `/cooperatives/${cooperative.id}/invoices/member`,
        {
          method: "POST",
          headers: {
            "Idempotency-Key": idempotencyKey(),
            ...(invoice.environment === "PRODUCTION"
              ? { "X-Confirm-Production": "true" }
              : {}),
          },
          body: JSON.stringify({
            memberId: invoice.memberId,
            description: invoice.description,
            subtotalCents: Math.round(Number(invoice.amount) * 100),
            vatBps: invoice.vatBps,
            environment: invoice.environment,
          }),
        },
      );
      setMessage(`Factura cooperativa → socio procesada: ${result.status}.`);
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button className="linkbutton" onClick={show}>
        Emisión Cooperativa B
      </button>
      {open && (
        <div
          className="modalback"
          onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}
        >
          <div className="modal information-modal">
            <button className="modalclose" onClick={() => setOpen(false)}>
              ×
            </button>
            <small>COOPERATIVA B · EMISOR</small>
            <h2>{cooperative.legalName}</h2>
            <div className="import-grid">
              <form className="import-card" onSubmit={saveConfig}>
                <h3>Configuración de emisión</h3>
                <label>
                  Establecimiento
                  <input
                    required
                    pattern="[0-9]{3}"
                    value={configForm.establishment}
                    onChange={(e) =>
                      setConfigForm({
                        ...configForm,
                        establishment: e.target.value,
                      })
                    }
                  />
                </label>
                <label>
                  Punto de emisión
                  <input
                    required
                    pattern="[0-9]{3}"
                    value={configForm.emissionPoint}
                    onChange={(e) =>
                      setConfigForm({
                        ...configForm,
                        emissionPoint: e.target.value,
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
                    value={configForm.nextSequence}
                    onChange={(e) =>
                      setConfigForm({
                        ...configForm,
                        nextSequence: Number(e.target.value),
                      })
                    }
                  />
                </label>
                <button className="primary" disabled={busy}>
                  Guardar emisión
                </button>
              </form>
              <form className="import-card" onSubmit={uploadSignature}>
                <h3>Firma de la cooperativa</h3>
                <input required name="file" type="file" accept=".p12,.pfx" />
                <input
                  required
                  name="password"
                  type="password"
                  placeholder="Contraseña de la firma"
                />
                <button className="primary" disabled={busy}>
                  {cooperative.signatures?.[0]
                    ? "Renovar firma"
                    : "Cargar firma"}
                </button>
              </form>
            </div>
            <form className="panel entity-form" onSubmit={issue}>
              <h3>Factura Cooperativa B → Socio</h3>
              <div className="form-grid">
                <label>
                  Socio
                  <select
                    required
                    value={invoice.memberId}
                    onChange={(e) =>
                      setInvoice({ ...invoice, memberId: e.target.value })
                    }
                  >
                    <option value="">Seleccionar…</option>
                    {members.map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.legalName} — {member.ruc}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Importe sin IVA
                  <input
                    required
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={invoice.amount}
                    onChange={(e) =>
                      setInvoice({ ...invoice, amount: e.target.value })
                    }
                  />
                </label>
                <label>
                  IVA
                  <select
                    value={invoice.vatBps}
                    onChange={(e) =>
                      setInvoice({ ...invoice, vatBps: Number(e.target.value) })
                    }
                  >
                    <option value={0}>0%</option>
                    <option value={1500}>15%</option>
                  </select>
                </label>
                <label>
                  Ambiente
                  <select
                    value={invoice.environment}
                    onChange={(e) =>
                      setInvoice({ ...invoice, environment: e.target.value })
                    }
                  >
                    <option value="TESTING">Pruebas</option>
                    <option value="PRODUCTION">Producción</option>
                  </select>
                </label>
                <label className="wide">
                  Descripción
                  <input
                    required
                    value={invoice.description}
                    onChange={(e) =>
                      setInvoice({ ...invoice, description: e.target.value })
                    }
                  />
                </label>
              </div>
              <button className="primary" disabled={busy || !invoice.memberId}>
                Emitir al socio
              </button>
            </form>
            {message && (
              <div
                className={
                  message.includes("guardada") || message.includes("procesada")
                    ? "notice"
                    : "error"
                }
              >
                {message}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
function CompanyInvitationAction({ cooperative, reload }: { cooperative: any; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const account = cooperative.assignments?.[0]?.user;
  const pendingUntil = account?.pendingPasswordExpiresAt ? new Date(account.pendingPasswordExpiresAt) : null;
  const pending = pendingUntil && pendingUntil > new Date();
  async function send() {
    if (!cooperative.email) return setMessage("Registra primero el correo de la empresa.");
    if (!window.confirm(`¿Enviar credenciales empresariales de 24 horas a ${cooperative.email}? La clave anterior seguirá vigente hasta utilizar la nueva.`)) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await call(`/cooperatives/${cooperative.id}/access-invitation`, { method: "POST" });
      setMessage(`Credenciales enviadas a ${result.deliveredTo}.`);
      await reload();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <div className="mobile-invitation-action">
    <button className="linkbutton mobile-access-button" disabled={busy || !cooperative.email} onClick={send}>
      {busy ? "Enviando correo…" : account ? "Reenviar acceso empresarial" : "Enviar acceso empresarial"}
    </button>
    {pending && <small className="mobile-access-pending">Invitación pendiente hasta {pendingUntil!.toLocaleString("es-EC")}</small>}
    {message && <small className={message.startsWith("Credenciales enviadas") ? "mobile-access-ok" : "mobile-access-error"}>{message}</small>}
  </div>;
}

function MobileInvitationAction({ driver, reload }: { driver: any; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const pendingUntil = driver.mobileUser?.pendingPasswordExpiresAt ? new Date(driver.mobileUser.pendingPasswordExpiresAt) : null;
  const pending = pendingUntil && pendingUntil > new Date();
  async function send() {
    if (!driver.email) return setMessage("Registra primero el correo del socio.");
    if (!window.confirm(`¿Enviar un acceso temporal de 24 horas a ${driver.email}? La clave actual seguirá vigente hasta que el socio utilice la nueva.`)) return;
    setBusy(true); setMessage("");
    try {
      const result = await call(`/drivers/${driver.id}/mobile-invitation`, { method: "POST" });
      setMessage(`Acceso enviado a ${result.deliveredTo}. Caduca en 24 horas.`);
      await reload();
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }
  return <div className="mobile-invitation-action">
    <button className="linkbutton mobile-access-button" disabled={busy || !driver.email} onClick={send}>
      {busy ? "Enviando correo…" : driver.mobileUser ? "Reenviar acceso móvil" : "Enviar acceso móvil"}
    </button>
    {pending && <small className="mobile-access-pending">Invitación pendiente hasta {pendingUntil!.toLocaleString("es-EC")}</small>}
    {message && <small className={message.startsWith("Acceso enviado") ? "mobile-access-ok" : "mobile-access-error"}>{message}</small>}
  </div>;
}

function DriversPage({
  rows,
  reload,
  selectedCooperativeId,
}: {
  rows: any[];
  reload: () => Promise<void>;
  selectedCooperativeId: string;
}) {
  const empty = {
    cooperativeId: "",
    ruc: "",
    legalName: "",
    tradeName: "",
    email: "",
    establishment: "001",
    emissionPoint: "001",
  };
  const [cooperatives, setCooperatives] = useState<any[]>([]),
    [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [consulted, setConsulted] = useState(false),
    [taxData, setTaxData] = useState<any>(null),
    [message, setMessage] = useState(""),
    [form, setForm] = useState({
      ...empty,
      cooperativeId: selectedCooperativeId,
    }),
    [memberPage, setMemberPage] = useState(1),
    [memberPageSize, setMemberPageSize] = useState(10);
  const memberPages = Math.max(1, Math.ceil(rows.length / memberPageSize)),
    memberCurrent = Math.min(memberPage, memberPages),
    memberRows = rows.slice(
      (memberCurrent - 1) * memberPageSize,
      memberCurrent * memberPageSize,
    );
  useEffect(() => {
    call("/cooperatives")
      .then(setCooperatives)
      .catch((e) => setMessage(e.message));
  }, []);
  useEffect(() => {
    if (selectedCooperativeId)
      setForm((current) => ({
        ...current,
        cooperativeId: selectedCooperativeId,
      }));
  }, [selectedCooperativeId]);
  async function lookup() {
    setBusy(true);
    setMessage("");
    setConsulted(false);
    try {
      const result = await call(`/taxpayers/${form.ruc}`);
      setForm({
        ...form,
        legalName: result.legalName || "",
        tradeName: result.tradeName || "",
        email: result.email || form.email || "",
      });
      setTaxData(result);
      setConsulted(true);
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!consulted) {
      setMessage("Consulta y verifica el RUC antes de guardar.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const item = await call("/drivers", {
        method: "POST",
        body: JSON.stringify(form),
      });
      await call(`/drivers/${item.id}/validate`, { method: "POST" });
      setOpen(false);
      setForm({ ...empty, cooperativeId: selectedCooperativeId });
      setTaxData(null);
      setConsulted(false);
      await reload();
    } catch (e) {
      setMessage((e as Error).message);
      await reload();
    } finally {
      setBusy(false);
    }
  }
  async function validate(id: string) {
    setBusy(true);
    try {
      await call(`/drivers/${id}/validate`, { method: "POST" });
      await reload();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="actions">
        <p>
          {selectedCooperativeId ? (
            <>
              <a href="?view=cooperatives">← Cooperativas</a> · Socios de{" "}
              {rows[0]?.cooperative?.legalName || "la cooperativa"}
            </>
          ) : (
            "Todos los socios registrados."
          )}
        </p>
        <button
          className="primary"
          disabled={!selectedCooperativeId}
          onClick={() => setOpen(!open)}
        >
          {open ? "Cancelar" : "Nuevo socio"}
        </button>
      </div>
      {message && <div className="error">{message}</div>}
      {!cooperatives.length && (
        <div className="notice">Primero debes crear una cooperativa.</div>
      )}
      {open && (
        <form className="panel entity-form" onSubmit={submit}>
          <h2>Nuevo socio</h2>
          {!selectedCooperativeId && (
            <div className="form-grid">
              <label>
                Cooperativa
                <select
                  required
                  value={form.cooperativeId}
                  onChange={(e) =>
                    setForm({ ...form, cooperativeId: e.target.value })
                  }
                >
                  <option value="">Seleccionar…</option>
                  {cooperatives.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.legalName}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <div className="lookup-row">
            <label>
              RUC
              <input
                required
                pattern="[0-9]{13}"
                value={form.ruc}
                onChange={(e) => {
                  setForm({ ...form, ruc: e.target.value });
                  setConsulted(false);
                  setTaxData(null);
                }}
              />
            </label>
            <button
              type="button"
              className="secondary"
              disabled={busy || form.ruc.length !== 13}
              onClick={lookup}
            >
              {busy ? "Consultando…" : "Consultar RUC"}
            </button>
          </div>
          {taxData && (
            <div
              className={
                taxData.active ? "lookup-result ok" : "lookup-result bad"
              }
            >
              <b>{taxData.status}</b>
              <span>{taxData.activity || "Actividad no informada"}</span>
              <small>Fuente: {taxData.source || "SRI"}</small>
            </div>
          )}
          <div className="form-grid">
            <label>
              Razón social
              <input
                required
                readOnly={consulted}
                value={form.legalName}
                onChange={(e) =>
                  setForm({ ...form, legalName: e.target.value })
                }
              />
            </label>
            <label>
              Nombre comercial
              <input
                readOnly={consulted}
                value={form.tradeName}
                onChange={(e) =>
                  setForm({ ...form, tradeName: e.target.value })
                }
              />
            </label>
            <label>
              Correo para comprobantes
              <input
                required
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="cliente@gmail.com"
              />
            </label>
            <label>
              Establecimiento
              <input
                required
                pattern="[0-9]{3}"
                value={form.establishment}
                onChange={(e) =>
                  setForm({ ...form, establishment: e.target.value })
                }
              />
            </label>
            <label>
              Punto de emisión
              <input
                required
                pattern="[0-9]{3}"
                value={form.emissionPoint}
                onChange={(e) =>
                  setForm({ ...form, emissionPoint: e.target.value })
                }
              />
            </label>
          </div>
          <button
            className="primary"
            disabled={busy || !consulted || !taxData?.active}
          >
            {busy ? "Guardando…" : "Guardar socio"}
          </button>
        </form>
      )}
      <section className="panel member-list-panel">
        <div className="tablehead">
          <h2>{rows.length} socios</h2>
          <span>Datos consultados en SRI</span>
        </div>
        <table>
          <thead>
            <tr>
              <th>Socio</th>
              <th>Emisión</th>
              <th>Firma</th>
              <th>Próxima factura</th>
              <th>Acciones</th>
              <th>Estado</th>
              <th>Configuración</th>
            </tr>
          </thead>
          <tbody>
            {memberRows.map((r) => (
              <tr key={r.id}>
                <td className="member-identity">
                  <strong>{r.legalName}</strong>
                  <small>RUC · {r.ruc}</small>
                  <small className="member-company">
                    Empresa ·{" "}
                    {r.cooperative?.legalName || "Sin empresa asignada"}
                  </small>
                </td>
                <td>
                  {r.establishment}-{r.emissionPoint}
                </td>
                <td>
                  {r.signatures?.[0]
                    ? new Date(r.signatures[0].expiresAt).toLocaleDateString(
                        "es-EC",
                      )
                    : "Sin firma"}
                </td>
                <td>
                  <DriverSchedule
                    rule={r.billingRule}
                    billingMode={r.billingMode || "PRODUCTION"}
                  />
                </td>
                <td className="member-actions-cell">
                  <div className="member-row-actions">
                    {!r.signatures?.[0] && (
                      <SignatureAction driver={r} reload={reload} />
                    )}
                    <EditDriverAction driver={r} reload={reload} />
                    <button
                      className="member-action-button tax"
                      onClick={() => {
                        history.pushState(
                          {},
                          "",
                          `?view=tax&driverId=${r.id}&cooperativeId=${r.cooperativeId}`,
                        );
                        location.reload();
                      }}
                    >
                      Control tributario
                    </button>
                    <ManualInvoiceAction driver={r} />
                  </div>
                </td>
                <td className="company-status-cell">
                  <DriverBillingMode driver={r} reload={reload} />
                </td>
                <td className="company-config-cell">
                  <details className="company-config-menu member-config-menu">
                    <summary>Configuración</summary>
                    <div className="company-config-popover">
                      <div className="company-config-meta">
                        <small>Emisión</small>
                        <span>
                          {r.establishment}-{r.emissionPoint} · Sec.{" "}
                          {r.nextSequence}
                        </span>
                      </div>
                      <div className="mobile-access-row">
                        <div className="company-config-meta">
                          <small>Correo y acceso móvil</small>
                          <span>{r.email || "Sin correo registrado"}</span>
                        </div>
                        <MobileInvitationAction driver={r} reload={reload} />
                      </div>
                      {r.signatures?.[0] && (
                        <div className="company-config-meta">
                          <small>Firma electrónica</small>
                          <span>
                            Vigente hasta{" "}
                            {new Date(
                              r.signatures[0].expiresAt,
                            ).toLocaleDateString("es-EC")}
                          </span>
                        </div>
                      )}
                      {r.signatures?.[0] && (
                        <SignatureAction driver={r} reload={reload} />
                      )}
                      <button
                        className="linkbutton"
                        disabled={busy}
                        onClick={() => validate(r.id)}
                      >
                        Revalidar datos del SRI
                      </button>
                    </div>
                  </details>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && (
          <div className="empty">No existen socios registrados.</div>
        )}
        <div className="pagination">
          <label>
            Por página{" "}
            <select
              value={memberPageSize}
              onChange={(e) => {
                setMemberPageSize(Number(e.target.value));
                setMemberPage(1);
              }}
            >
              <option>10</option>
              <option>25</option>
              <option>50</option>
            </select>
          </label>
          <button
            disabled={memberCurrent <= 1}
            onClick={() => setMemberPage(memberCurrent - 1)}
          >
            ← Anterior
          </button>
          <span>
            Página {memberCurrent} de {memberPages}
          </span>
          <button
            disabled={memberCurrent >= memberPages}
            onClick={() => setMemberPage(memberCurrent + 1)}
          >
            Siguiente →
          </button>
        </div>
      </section>
    </>
  );
}
function SriDownloadsPage({
  data,
  reload,
}: {
  data: any;
  reload: () => Promise<void>;
}) {
  const drivers = Array.isArray(data?.drivers) ? data.drivers : [];
  const [selectedId, setSelectedId] = useState(
    drivers.find((row: any) => row.sriCompany)?.id || drivers[0]?.id || "",
  );
  const [taxData, setTaxData] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [credentialOpen, setCredentialOpen] = useState(false);
  const [jobOpen, setJobOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const selected =
    drivers.find((row: any) => row.id === selectedId) || drivers[0];
  const [credentials, setCredentials] = useState({
    username: "",
    password: "",
  });
  const [credentialProgress, setCredentialProgress] = useState("");
  const [persistCredential, setPersistCredential] = useState(true);
  const [job, setJob] = useState({
    documentDirection: "RECEIVED",
    periodMode: "MONTH",
    referenceDate: new Date().toISOString().slice(0, 10),
  });
  const [schedule, setSchedule] = useState({
    documentDirection: "RECEIVED",
    cadence: "DAILY",
    periodMode: "DAY",
    localTime: "02:00",
    timezone: "America/Guayaquil",
    weekday: 1,
    monthDay: 1,
  });

  async function loadTax(driverId = selectedId) {
    if (!driverId) return setTaxData(null);
    try {
      setTaxData(await call(`/drivers/${driverId}/tax-control`));
    } catch (error) {
      setMessage((error as Error).message);
    }
  }
  useEffect(() => {
    void loadTax(selectedId);
  }, [selectedId]);
  useEffect(() => {
    if (!selectedId && drivers[0]) setSelectedId(drivers[0].id);
    if (selected?.sriCompany)
      setCredentials((current) => ({
        ...current,
        username: selected.sriCompany.username || selected.ruc,
      }));
    else if (selected)
      setCredentials((current) => ({ ...current, username: selected.ruc }));
  }, [selectedId, data]);

  async function run(
    action: () => Promise<any>,
    success: (result: any) => string,
  ) {
    setBusy(true);
    setMessage("");
    try {
      const result = await action();
      setMessage(success(result));
      await reload();
      await loadTax(selectedId);
      return true;
    } catch (error) {
      setMessage((error as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function downloadExpense(expense: any) {
    const token = localStorage.getItem("token");
    const response = await fetch(
      `${API}/drivers/${selected.id}/expenses/${expense.id}/xml`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    );
    if (!response.ok) throw new Error("No se pudo descargar el XML");
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${expense.documentNumber || expense.accessKey}.xml`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  const expenses = Array.isArray(taxData?.expenses) ? taxData.expenses : [];
  const total = expenses.reduce(
    (sum: number, row: any) => sum + row.totalCents,
    0,
  );
  const subtotal = expenses.reduce(
    (sum: number, row: any) => sum + row.subtotalCents,
    0,
  );
  const vat = expenses.reduce((sum: number, row: any) => sum + row.vatCents, 0);
  const suppliers = new Set(expenses.map((row: any) => row.issuerRuc)).size;
  const jobs = selected?.sriJobs || [];
  const schedules = selected?.sriSchedules || [];
  const statusLabel = (value: string) =>
    (
      ({
        PENDIENTE: "Pendiente",
        PROCESANDO: "Procesando",
        COMPLETADO: "Completado",
        SIN_DOCUMENTOS: "Sin documentos",
        SESION_EXPIRADA: "Sesión expirada",
        ERROR_SRI: "Error SRI",
        ERROR_API: "Error API",
        ERROR_DESCARGA: "Error de descarga",
        REQUIERE_INTERVENCION: "Requiere intervención",
      }) as Record<string, string>
    )[value] || value;
  const isError = (value: string) =>
    /ERROR|EXPIRADA|INTERVENCION/.test(value || "");

  if (!selected)
    return (
      <div className="empty-state">
        Registra un socio o contribuyente antes de configurar descargas.
      </div>
    );
  return (
    <div className="sri-fusion-page">
      <section className="sri-fusion-hero">
        <div>
          <small>AUTOMATIZACIÓN SRI</small>
          <h2>Linux descarga · AutoFact organiza</h2>
          <p>
            Ejecuta manualmente o programa por separado compras recibidas y
            ventas emitidas.
          </p>
        </div>
        <div
          className={`worker-pill ${data.dashboard?.automationOnline ? "online" : "offline"}`}
        >
          <i />
          <span>
            {data.dashboard?.automationOnline
              ? "Linux conectado"
              : "Linux desconectado"}
          </span>
        </div>
      </section>
      <section className="sri-global-metrics">
        <article>
          <span>Contribuyentes vinculados</span>
          <b>{drivers.filter((row: any) => row.sriCompany).length}</b>
          <small>de {drivers.length} registrados</small>
        </article>
        <article>
          <span>Descargas pendientes</span>
          <b>{data.dashboard?.pendingJobs || 0}</b>
          <small>trabajos en cola</small>
        </article>
        <article>
          <span>Requieren revisión</span>
          <b>{data.dashboard?.interventionJobs || 0}</b>
          <small>errores visibles</small>
        </article>
        <article>
          <span>XML del descargador</span>
          <b>{data.dashboard?.reports || 0}</b>
          <small>procesados en el motor</small>
        </article>
      </section>
      <section className="sri-driver-strip">
        {drivers.map((driver: any) => (
          <button
            key={driver.id}
            className={driver.id === selected.id ? "active" : ""}
            onClick={() => setSelectedId(driver.id)}
          >
            <span>{driver.sriCompany ? "Conectado" : "Sin credencial"}</span>
            <b>{driver.legalName}</b>
            <small>{driver.ruc}</small>
          </button>
        ))}
      </section>
      {message && (
        <div
          className={
            /correct|sincroniz|guardad|encolad|eliminad|importad/i.test(message)
              ? "notice"
              : "error"
          }
        >
          {message}
        </div>
      )}
      <section className="sri-company-head panel">
        <div>
          <small>CONTRIBUYENTE SELECCIONADO</small>
          <h2>{selected.legalName}</h2>
          <p>
            {selected.ruc} · {selected.cooperative?.legalName}
          </p>
          <div className="sri-tags">
            <span className={selected.sriCompany ? "ok" : "warn"}>
              {selected.sriCompany
                ? `Credencial cifrada v${selected.sriCompany.credentials_key_version}`
                : "Credencial pendiente"}
            </span>
            <span>{schedules.length} programación(es)</span>
            <span>{jobs.length} ejecución(es)</span>
          </div>
        </div>
        <div className="sri-actions">
          <button
            className="secondary"
            onClick={() => {
              setPersistCredential(true);
              setCredentialProgress("");
              setMessage("");
              setCredentialOpen(true);
            }}
          >
            {selected.sriCompany ? "Rotar clave SRI" : "Guardar credencial SRI"}
          </button>
          <button
            className="primary"
            disabled={!selected.sriCompany}
            onClick={() => {
              setJob((value) => ({ ...value, documentDirection: "RECEIVED" }));
              setJobOpen(true);
            }}
          >
            Descargar recibidos
          </button>
          <button
            className="primary"
            disabled={!selected.sriCompany}
            onClick={() => {
              setJob((value) => ({
                ...value,
                documentDirection: "ISSUED",
                periodMode:
                  value.periodMode === "YEAR" ? "MONTH" : value.periodMode,
              }));
              setJobOpen(true);
            }}
          >
            Descargar emitidos
          </button>
          <button
            className="secondary"
            disabled={!selected.sriCompany}
            onClick={() => setScheduleOpen(true)}
          >
            Programar (opcional)
          </button>
          <button
            className="secondary"
            disabled={busy}
            onClick={() =>
              run(
                () =>
                  call("/sri-downloads/sync", { method: "POST", body: "{}" }),
                (result) =>
                  `Sincronización correcta: ${result.imported} nuevas y ${result.duplicates} duplicadas.`,
              )
            }
          >
            Sincronizar XML
          </button>
        </div>
      </section>
      <section className="sri-purchase-metrics">
        <article>
          <span>Facturas recibidas</span>
          <b>{expenses.length}</b>
          <small>compras del contribuyente</small>
        </article>
        <article>
          <span>Consumo total</span>
          <b>${(total / 100).toFixed(2)}</b>
          <small>documentos recibidos</small>
        </article>
        <article>
          <span>Subtotal</span>
          <b>${(subtotal / 100).toFixed(2)}</b>
          <small>antes de impuestos</small>
        </article>
        <article>
          <span>IVA y otros</span>
          <b>${(vat / 100).toFixed(2)}</b>
          <small>crédito estimado</small>
        </article>
        <article>
          <span>Proveedores</span>
          <b>{suppliers}</b>
          <small>emisores distintos</small>
        </article>
      </section>
      <div className="sri-two-columns">
        <section className="panel">
          <div className="tablehead">
            <div>
              <small>HISTORIAL AUTOMÁTICO</small>
              <h2>Últimas ejecuciones</h2>
            </div>
          </div>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Período</th>
                  <th>Estado</th>
                  <th>Descargados</th>
                  <th>Creado</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {jobs.length ? (
                  jobs.slice(0, 12).map((row: any) => (
                    <tr key={row.id}>
                      <td>
                        <b>{row.period_mode}</b>
                        <small>
                          {row.date_from} — {row.date_to}
                        </small>
                      </td>
                      <td>
                        <span
                          className={`sri-status ${isError(row.status) ? "bad" : row.status === "COMPLETADO" ? "good" : "pending"}`}
                        >
                          {statusLabel(row.status)}
                        </span>
                        {row.error_message && (
                          <small className="job-reason">
                            {row.error_message}
                          </small>
                        )}
                      </td>
                      <td>
                        {row.downloaded_count || 0} / {row.found_count || 0}
                      </td>
                      <td>
                        {new Date(row.created_at).toLocaleString("es-EC")}
                      </td>
                      <td>
                        <div className="row-actions">
                          {isError(row.status) && (
                            <button
                              className="secondary"
                              disabled={busy}
                              onClick={() => {
                                if (
                                  window.confirm(
                                    "¿Eliminar esta ejecución fallida del historial? Los comprobantes ya registrados no se tocan.",
                                  )
                                )
                                  run(
                                    () =>
                                      call(`/sri-downloads/jobs/${row.id}`, {
                                        method: "DELETE",
                                      }),
                                    () => "Ejecución eliminada del historial.",
                                  );
                              }}
                            >
                              Eliminar
                            </button>
                          )}
                          {isError(row.status) && (
                            <button
                              disabled={busy}
                              onClick={() =>
                                run(
                                  () =>
                                    call(
                                      `/sri-downloads/jobs/${row.id}/retry`,
                                      { method: "POST", body: "{}" },
                                    ),
                                  () => "Ejecución reenviada correctamente.",
                                )
                              }
                            >
                              Reintentar
                            </button>
                          )}
                          <button
                            disabled={busy || row.status === "PROCESANDO"}
                            onClick={() =>
                              window.confirm(
                                "¿Eliminar esta ejecución? Los XML importados se conservarán.",
                              ) &&
                              run(
                                () =>
                                  call(`/sri-downloads/jobs/${row.id}`, {
                                    method: "DELETE",
                                  }),
                                () => "Ejecución eliminada.",
                              )
                            }
                          >
                            Eliminar
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={5}>
                      No existen ejecuciones para este contribuyente.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
        <section className="panel">
          <div className="tablehead">
            <div>
              <small>REGLAS ACTIVAS</small>
              <h2>Programaciones</h2>
            </div>
          </div>
          {schedules.length ? (
            schedules.map((row: any) => (
              <article className="schedule-row" key={row.id}>
                <div>
                  <b>
                    {row.cadence} · {row.period_mode}
                  </b>
                  <small>
                    {String(row.local_time).slice(0, 5)} · {row.timezone}
                  </small>
                </div>
                <span>{row.enabled ? "Activa" : "Pausada"}</span>
              </article>
            ))
          ) : (
            <div className="empty-state compact">
              Todavía no hay programaciones.
            </div>
          )}
          <div className="windows-note">
            <b>El ejecutor continúa en Windows</b>
            <p>
              Si ese computador se apaga, los trabajos permanecen en cola y se
              procesan cuando vuelva a conectarse.
            </p>
          </div>
        </section>
      </div>
      <section className="panel">
        <div className="tablehead">
          <div>
            <small>COMPRAS RECIBIDAS</small>
            <h2>XML visibles y legibles</h2>
          </div>
          <button
            className="secondary"
            onClick={() => {
              history.pushState(
                {},
                "",
                `?view=tax&driverId=${selected.id}&cooperativeId=${selected.cooperativeId}`,
              );
              location.reload();
            }}
          >
            Ver control tributario completo
          </button>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Proveedor</th>
                <th>Comprobante</th>
                <th>Subtotal</th>
                <th>IVA</th>
                <th>Total</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {expenses.slice(0, 100).map((row: any) => (
                <tr key={row.id}>
                  <td>{new Date(row.issuedAt).toLocaleDateString("es-EC")}</td>
                  <td>
                    <b>{row.issuerName}</b>
                    <small>{row.issuerRuc}</small>
                  </td>
                  <td>{row.documentNumber}</td>
                  <td>${(row.subtotalCents / 100).toFixed(2)}</td>
                  <td>${(row.vatCents / 100).toFixed(2)}</td>
                  <td>
                    <b>${(row.totalCents / 100).toFixed(2)}</b>
                  </td>
                  <td>
                    <button
                      onClick={() =>
                        downloadExpense(row).catch((error) =>
                          setMessage(error.message),
                        )
                      }
                    >
                      XML
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {credentialOpen && (
        <div
          className="modalback"
          onMouseDown={(event) =>
            event.target === event.currentTarget &&
            !busy &&
            setCredentialOpen(false)
          }
        >
          <form
            className="modal sri-modal"
            onSubmit={async (event) => {
              event.preventDefault();
              const ok = await run(
                async () => {
                  try {
                    return await verifyAndSaveSriCredentials(
                      call,
                      `/drivers/${selected.id}/sri-downloads`,
                      credentials,
                      setCredentialProgress,
                    );
                  } finally {
                    setCredentialProgress("");
                  }
                },
                () =>
                  "Acceso al SRI verificado. Credencial cifrada y guardada.",
              );
              if (ok) {
                setCredentialOpen(false);
                setCredentials((current) => ({ ...current, password: "" }));
              }
            }}
          >
            <button
              type="button"
              className="modalclose"
              disabled={busy}
              onClick={() => setCredentialOpen(false)}
            >
              ×
            </button>
            <small>CONEXIÓN SEGURA</small>
            <h2>
              {selected.sriCompany
                ? "Rotar credencial SRI"
                : "Vincular al descargador SRI"}
            </h2>
            <p>
              Antes de guardar, el descargador iniciará una sesión nueva y
              confirmará el acceso directamente con el SRI.
            </p>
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
                minLength={8}
                type="password"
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
            <div className="credential-persistence">
              <label>
                <input
                  type="checkbox"
                  checked={persistCredential}
                  onChange={(event) =>
                    setPersistCredential(event.target.checked)
                  }
                />
                <span>
                  <b>Guardar para descargas automáticas</b>
                  <small>
                    Solo se guardará cifrada cuando el SRI confirme que el
                    usuario y la clave son correctos.
                  </small>
                </span>
              </label>
              <p>
                Si el SRI rechaza el acceso, la contraseña temporal se elimina y
                no reemplaza la credencial actual.
              </p>
            </div>
            {credentialProgress && (
              <div className="notice">{credentialProgress}</div>
            )}
            {message && <div className="error">{message}</div>}
            <div className="modalactions">
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => setCredentialOpen(false)}
              >
                Cancelar
              </button>
              <button
                className="primary"
                disabled={
                  busy || !persistCredential || credentials.password.length < 8
                }
              >
                {busy ? "Verificando con el SRI…" : "Verificar y guardar"}
              </button>
            </div>
          </form>
        </div>
      )}
      {jobOpen && (
        <div
          className="modalback"
          onMouseDown={(event) =>
            event.target === event.currentTarget && setJobOpen(false)
          }
        >
          <form
            className="modal sri-modal"
            onSubmit={(event) => {
              event.preventDefault();
              run(
                () =>
                  call(`/drivers/${selected.id}/sri-downloads/jobs`, {
                    method: "POST",
                    body: JSON.stringify(job),
                  }),
                () => "Descarga encolada correctamente en Linux.",
              ).then(() => setJobOpen(false));
            }}
          >
            <button
              type="button"
              className="modalclose"
              onClick={() => setJobOpen(false)}
            >
              ×
            </button>
            <small>EJECUCIÓN MANUAL</small>
            <h2>
              {job.documentDirection === "ISSUED"
                ? "Descargar comprobantes emitidos"
                : "Descargar comprobantes recibidos"}
            </h2>
            <label>
              Zona
              <select
                value={job.documentDirection}
                onChange={(event) =>
                  setJob({
                    ...job,
                    documentDirection: event.target.value,
                    periodMode:
                      event.target.value === "ISSUED" &&
                      job.periodMode === "YEAR"
                        ? "MONTH"
                        : job.periodMode,
                  })
                }
              >
                <option value="RECEIVED">Recibidos · Compras</option>
                <option value="ISSUED">Emitidos · Ventas</option>
              </select>
            </label>
            <label>
              Período
              <select
                value={job.periodMode}
                onChange={(event) =>
                  setJob({ ...job, periodMode: event.target.value })
                }
              >
                <option value="DAY">Un día</option>
                <option value="WEEK">Una semana</option>
                <option value="MONTH">Mes completo</option>
                {job.documentDirection === "RECEIVED" && (
                  <option value="YEAR">Año completo</option>
                )}
              </select>
            </label>
            <label>
              Fecha de referencia
              <input
                required
                type="date"
                value={job.referenceDate}
                onChange={(event) =>
                  setJob({ ...job, referenceDate: event.target.value })
                }
              />
            </label>
            {job.documentDirection === "ISSUED" && (
              <div className="year-warning">
                Emitidos se consulta día por día y permite como máximo un mes.
              </div>
            )}
            {job.periodMode === "YEAR" && (
              <div className="year-warning">
                El año se procesará en 12 consultas mensuales y puede tardar
                varias horas.
              </div>
            )}
            <div className="modalactions">
              <button
                type="button"
                className="secondary"
                onClick={() => setJobOpen(false)}
              >
                Cancelar
              </button>
              <button className="primary" disabled={busy}>
                Enviar a Linux
              </button>
            </div>
          </form>
        </div>
      )}
      {scheduleOpen && (
        <div
          className="modalback"
          onMouseDown={(event) =>
            event.target === event.currentTarget && setScheduleOpen(false)
          }
        >
          <form
            className="modal sri-modal"
            onSubmit={(event) => {
              event.preventDefault();
              const payload = {
                ...schedule,
                weekday:
                  schedule.cadence === "WEEKLY" ? schedule.weekday : null,
                monthDay:
                  schedule.cadence === "MONTHLY" ? schedule.monthDay : null,
              };
              run(
                () =>
                  call(`/drivers/${selected.id}/sri-downloads/schedules`, {
                    method: "POST",
                    body: JSON.stringify(payload),
                  }),
                () => "Programación opcional guardada correctamente.",
              ).then(() => setScheduleOpen(false));
            }}
          >
            <button
              type="button"
              className="modalclose"
              onClick={() => setScheduleOpen(false)}
            >
              ×
            </button>
            <small>AUTOMATIZACIÓN OPCIONAL</small>
            <h2>Nueva programación</h2>
            <div className="form-grid">
              <label>
                Zona
                <select
                  value={schedule.documentDirection}
                  onChange={(event) =>
                    setSchedule({
                      ...schedule,
                      documentDirection: event.target.value,
                      periodMode:
                        event.target.value === "ISSUED" &&
                        schedule.periodMode === "YEAR"
                          ? "MONTH"
                          : schedule.periodMode,
                    })
                  }
                >
                  <option value="RECEIVED">Recibidos · Compras</option>
                  <option value="ISSUED">Emitidos · Ventas</option>
                </select>
              </label>
              <label>
                Frecuencia
                <select
                  value={schedule.cadence}
                  onChange={(event) =>
                    setSchedule({ ...schedule, cadence: event.target.value })
                  }
                >
                  <option value="DAILY">Diaria</option>
                  <option value="WEEKLY">Semanal</option>
                  <option value="MONTHLY">Mensual</option>
                </select>
              </label>
              <label>
                Período a consultar
                <select
                  value={schedule.periodMode}
                  onChange={(event) =>
                    setSchedule({ ...schedule, periodMode: event.target.value })
                  }
                >
                  <option value="DAY">Un día</option>
                  <option value="WEEK">Una semana</option>
                  <option value="MONTH">Un mes</option>
                  {schedule.documentDirection === "RECEIVED" && (
                    <option value="YEAR">Un año</option>
                  )}
                </select>
              </label>
              <label>
                Hora
                <input
                  type="time"
                  required
                  value={schedule.localTime}
                  onChange={(event) =>
                    setSchedule({ ...schedule, localTime: event.target.value })
                  }
                />
              </label>
              {schedule.cadence === "WEEKLY" && (
                <label>
                  Día
                  <select
                    value={schedule.weekday}
                    onChange={(event) =>
                      setSchedule({
                        ...schedule,
                        weekday: Number(event.target.value),
                      })
                    }
                  >
                    <option value={1}>Lunes</option>
                    <option value={2}>Martes</option>
                    <option value={3}>Miércoles</option>
                    <option value={4}>Jueves</option>
                    <option value={5}>Viernes</option>
                    <option value={6}>Sábado</option>
                    <option value={7}>Domingo</option>
                  </select>
                </label>
              )}
              {schedule.cadence === "MONTHLY" && (
                <label>
                  Día del mes
                  <input
                    type="number"
                    min={1}
                    max={28}
                    value={schedule.monthDay}
                    onChange={(event) =>
                      setSchedule({
                        ...schedule,
                        monthDay: Number(event.target.value),
                      })
                    }
                  />
                </label>
              )}
            </div>
            <div className="modalactions">
              <button
                type="button"
                className="secondary"
                onClick={() => setScheduleOpen(false)}
              >
                Cancelar
              </button>
              <button className="primary" disabled={busy}>
                Guardar programación
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function DriverSriControls({
  driver,
  reloadTax,
}: {
  driver: any;
  reloadTax: () => Promise<void>;
}) {
  const [managementOpen, setManagementOpen] = useState(false);
  const today = new Date().toISOString().slice(0, 10);
  const [configuration, setConfiguration] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [credentialOpen, setCredentialOpen] = useState(false);
  const [jobOpen, setJobOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const [credentials, setCredentials] = useState({
    username: driver.ruc,
    password: "",
  });
  const [credentialProgress, setCredentialProgress] = useState("");
  const [persistCredential, setPersistCredential] = useState(true);
  const [job, setJob] = useState({
    documentDirection: "RECEIVED",
    periodMode: "MONTH",
    referenceDate: today,
  });
  const [schedule, setSchedule] = useState({
    documentDirection: "RECEIVED",
    cadence: "DAILY",
    periodMode: "DAY",
    localTime: "02:00",
    timezone: "America/Guayaquil",
    weekday: 1,
    monthDay: 1,
  });
  const [dailySchedules, setDailySchedules] = useState({
    receivedTime: "02:00",
    issuedTime: "03:00",
    timezone: "America/Guayaquil",
  });
  const [showAllJobs, setShowAllJobs] = useState(false);

  async function loadConfiguration() {
    try {
      setConfiguration(await call(`/drivers/${driver.id}/sri-downloads`));
      setLastUpdatedAt(new Date());
    } catch (error) {
      setMessage((error as Error).message);
    }
  }

  useEffect(() => {
    void loadConfiguration();
  }, [driver.id]);

  async function run(
    task: () => Promise<any>,
    success: (result: any) => string,
  ) {
    setBusy(true);
    setMessage("");
    try {
      const result = await task();
      setMessage(success(result));
      await loadConfiguration();
      await reloadTax();
      return true;
    } catch (error) {
      setMessage((error as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const company = configuration?.sriCompany;
  const jobs = configuration?.jobs || [];
  // La tarjeta muestra solo las últimas; el historial completo queda a un clic
  // para que la vista no crezca sin límite.
  const VISIBLES = 4;
  const jobsShown = showAllJobs ? jobs : jobs.slice(0, VISIBLES);
  const schedules = configuration?.schedules || [];
  const hasFailure = (status: string) =>
    /ERROR|EXPIRADA|INTERVENCION/.test(status || "");
  const periodLabel = (value: string) =>
    (
      ({ DAY: "Día", WEEK: "Semana", MONTH: "Mes", YEAR: "Año" }) as Record<
        string,
        string
      >
    )[value] || value;
  const cadenceLabel = (value: string) =>
    (
      ({ DAILY: "Diaria", WEEKLY: "Semanal", MONTHLY: "Mensual" }) as Record<
        string,
        string
      >
    )[value] || value;
  const statusLabel = (value: string) =>
    (
      ({
        PENDIENTE: "Pendiente",
        PROCESANDO: "Procesando",
        COMPLETADO: "Completado",
        SIN_DOCUMENTOS: "Sin documentos",
        SESION_EXPIRADA: "Sesión expirada",
        ERROR_SRI: "Error SRI",
        ERROR_API: "Error API",
        ERROR_DESCARGA: "Error de descarga",
        REQUIERE_INTERVENCION: "Requiere intervención",
      }) as Record<string, string>
    )[value] || value;

  return (
    <section className="panel sri-tax-control">
      <div className="sri-tax-heading">
        <div>
          <small>AUTOMATIZACIÓN TRIBUTARIA</small>
          <h2>Descargas recibidas y emitidas del SRI</h2>
          <p>
            Configuración exclusiva del socio {driver.ruc}. Use manualmente cada
            zona o prográmela si lo necesita.
          </p>
        </div>
        <div className="sri-heading-actions">
          <span className={`worker-pill ${configuration?.automationOnline ? "online" : "offline"}`}>
            <i />
            {configuration?.automationOnline ? "Linux conectado" : "Linux desconectado"}
          </span>
          <button className="section-toggle" aria-expanded={managementOpen} onClick={() => setManagementOpen((value) => !value)}>
            {managementOpen ? "Ocultar gestión" : "Gestionar descargas"} <b>{managementOpen ? "⌃" : "⌄"}</b>
          </button>
        </div>
      </div>
      {managementOpen && <>
      <div className="sri-tax-status">
        <article>
          <span>Credencial</span>
          <b>
            {company
              ? `Cifrada v${company.credentials_key_version}`
              : "Sin configurar"}
          </b>
          <small>
            {company ? company.username : "Registra usuario y clave SRI"}
          </small>
        </article>
        <article>
          <span>XML del socio</span>
          <b>{configuration?.reports || 0}</b>
          <small>
            {configuration?.receivedReports || 0} recibidos ·{" "}
            {configuration?.issuedReports || 0} emitidos
          </small>
        </article>
        <article>
          <span>Programaciones</span>
          <b>{schedules.length}</b>
          <small>reglas configuradas</small>
        </article>
        <article>
          <span>Ejecuciones</span>
          <b>{jobs.length}</b>
          <small>historial del socio</small>
        </article>
      </div>
      <div className="sri-tax-actions">
        <button
          className="secondary"
          onClick={() => {
            setCredentials({
              username: company?.username || driver.ruc,
              password: "",
            });
            setPersistCredential(true);
            setCredentialProgress("");
            setMessage("");
            setCredentialOpen(true);
          }}
        >
          {company ? "Rotar credencial SRI" : "Configurar credencial SRI"}
        </button>
        <button
          className="primary"
          disabled={!company || busy}
          onClick={() => {
            setJob((value) => ({ ...value, documentDirection: "RECEIVED" }));
            setJobOpen(true);
          }}
        >
          Descargar recibidos
        </button>
        <button
          className="primary"
          disabled={!company || busy}
          onClick={() => {
            setJob((value) => ({
              ...value,
              documentDirection: "ISSUED",
              periodMode:
                value.periodMode === "YEAR" ? "MONTH" : value.periodMode,
            }));
            setJobOpen(true);
          }}
        >
          Descargar emitidos
        </button>
        <button
          className="secondary"
          disabled={!company || busy}
          onClick={() => setScheduleOpen(true)}
        >
          Programar (opcional)
        </button>
        <button
          className="secondary"
          disabled={!company || busy}
          onClick={() =>
            run(
              () => call("/sri-downloads/sync", { method: "POST", body: "{}" }),
              (result) =>
                `Sincronización: ${result.imported} nuevos y ${result.duplicates} existentes.`,
            )
          }
        >
          {busy ? "Sincronizando…" : "Sincronizar ahora"}
        </button>
      </div>
      <p className="sri-last-update">
        Sin actualización automática · Última descarga SRI:{" "}
        {configuration?.lastSynchronizedAt
          ? new Date(configuration.lastSynchronizedAt).toLocaleString("es-EC")
          : "sin ejecuciones"}{" "}
        · Vista actualizada:{" "}
        {lastUpdatedAt ? lastUpdatedAt.toLocaleString("es-EC") : "pendiente"}
      </p>
      {message && (
        <div
          className={
            /correct|actualiz|encol|guardad/i.test(message) ? "notice" : "error"
          }
        >
          {message}
        </div>
      )}
      {company && (
        <div className="sri-tax-grid">
          <div>
            <h3>Últimas ejecuciones</h3>
            {jobs.length ? (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Zona y período</th>
                      <th>Estado</th>
                      <th>Descargados</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {jobsShown.map((row: any) => (
                      <tr key={row.id}>
                        <td>
                          <b>
                            {row.document_direction === "ISSUED"
                              ? "Emitidos · Ventas"
                              : "Recibidos · Compras"}
                          </b>
                          <small>
                            {periodLabel(row.period_mode)} ·{" "}
                            {String(row.period_start).slice(0, 10)} —{" "}
                            {String(row.period_end).slice(0, 10)}
                          </small>
                        </td>
                        <td>
                          <span
                            className={`sri-status ${hasFailure(row.status) ? "bad" : row.status === "COMPLETADO" ? "good" : "pending"}`}
                          >
                            {statusLabel(row.status)}
                          </span>
                          {row.error_detail && (
                            <small className="job-reason">
                              {row.error_detail}
                            </small>
                          )}
                        </td>
                        <td>
                          {row.downloaded_count || 0} / {row.found_count || 0}
                        </td>
                        <td>
                          {hasFailure(row.status) && (
                            <div className="row-actions">
                              <button
                                disabled={busy}
                                onClick={() =>
                                  run(
                                    () =>
                                      call(
                                        `/sri-downloads/jobs/${row.id}/retry`,
                                        { method: "POST", body: "{}" },
                                      ),
                                    () => "Ejecución reenviada a Linux.",
                                  )
                                }
                              >
                                Reintentar
                              </button>
                              <button
                                className="secondary"
                                disabled={busy}
                                onClick={() => {
                                  if (
                                    window.confirm(
                                      "¿Eliminar esta ejecución fallida del historial? Los comprobantes ya registrados no se tocan.",
                                    )
                                  )
                                    run(
                                      () =>
                                        call(`/sri-downloads/jobs/${row.id}`, {
                                          method: "DELETE",
                                        }),
                                      () =>
                                        "Ejecución eliminada del historial.",
                                    );
                                }}
                              >
                                Eliminar
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="empty-state compact">
                Todavía no existen ejecuciones.
              </p>
            )}
            {jobs.length > VISIBLES && (
              <button
                type="button"
                className="linkbutton"
                onClick={() => setShowAllJobs(!showAllJobs)}
              >
                {showAllJobs ? "Ver menos" : `Ver todas (${jobs.length})`}
              </button>
            )}
          </div>
          <div>
            <h3>Programaciones automáticas</h3>
            {schedules.length ? (
              schedules.map((row: any) => (
                <div className="schedule-row" key={row.id}>
                  <div>
                    <b>
                      {row.document_direction === "ISSUED"
                        ? "Emitidos"
                        : "Recibidos"}{" "}
                      · {cadenceLabel(row.cadence)}
                    </b>
                    <small>
                      {periodLabel(row.period_mode)} ·{" "}
                      {String(row.local_time).slice(0, 5)} · {row.timezone}
                    </small>
                  </div>
                  <span>{row.enabled ? "Activa" : "Pausada"}</span>
                </div>
              ))
            ) : (
              <p className="empty-state compact">
                No hay programaciones. Las descargas manuales siguen
                disponibles.
              </p>
            )}
            <div className="year-note">
              <b>Sincronización nocturna recomendada</b>
              <p>
                Todos los días consulta el día anterior ya cerrado. Las facturas
                se identifican por clave de acceso, por lo que no se crean
                duplicados.
              </p>
            </div>
          </div>
        </div>
      )}
      </>}

      {credentialOpen && (
        <div
          className="modalback"
          onMouseDown={(event) =>
            event.target === event.currentTarget &&
            !busy &&
            setCredentialOpen(false)
          }
        >
          <form
            className="modal sri-modal"
            onSubmit={async (event) => {
              event.preventDefault();
              const ok = await run(
                async () => {
                  try {
                    return await verifyAndSaveSriCredentials(
                      call,
                      `/drivers/${driver.id}/sri-downloads`,
                      credentials,
                      setCredentialProgress,
                    );
                  } finally {
                    setCredentialProgress("");
                  }
                },
                () =>
                  "Acceso al SRI verificado. Credencial cifrada y guardada.",
              );
              if (ok) {
                setCredentialOpen(false);
                setCredentials((current) => ({ ...current, password: "" }));
              }
            }}
          >
            <button
              type="button"
              className="modalclose"
              disabled={busy}
              onClick={() => setCredentialOpen(false)}
            >
              ×
            </button>
            <small>CONFIGURACIÓN DEL SOCIO</small>
            <h2>
              {company ? "Rotar credencial SRI" : "Conectar socio con el SRI"}
            </h2>
            <p>
              Antes de guardar, el descargador confirmará el usuario y la clave
              directamente con el SRI.
            </p>
            <label>
              Usuario SRI o RUC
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
                minLength={8}
                type="password"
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
            <div className="credential-persistence">
              <label>
                <input
                  type="checkbox"
                  checked={persistCredential}
                  onChange={(event) =>
                    setPersistCredential(event.target.checked)
                  }
                />
                <span>
                  <b>Guardar para descargas automáticas</b>
                  <small>
                    Solo se guardará cifrada si el SRI confirma el acceso.
                  </small>
                </span>
              </label>
              <p>
                Una clave rechazada se elimina y no reemplaza la credencial
                vigente.
              </p>
            </div>
            {credentialProgress && (
              <div className="notice">{credentialProgress}</div>
            )}
            {message && <div className="error">{message}</div>}
            <div className="modalactions">
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => setCredentialOpen(false)}
              >
                Cancelar
              </button>
              <button
                className="primary"
                disabled={
                  busy || !persistCredential || credentials.password.length < 8
                }
              >
                {busy ? "Verificando con el SRI…" : "Verificar y guardar"}
              </button>
            </div>
          </form>
        </div>
      )}
      {jobOpen && (
        <div
          className="modalback"
          onMouseDown={(event) =>
            event.target === event.currentTarget && setJobOpen(false)
          }
        >
          <form
            className="modal sri-modal"
            onSubmit={async (event) => {
              event.preventDefault();
              if (
                await run(
                  () =>
                    call(`/drivers/${driver.id}/sri-downloads/jobs`, {
                      method: "POST",
                      body: JSON.stringify(job),
                    }),
                  () => "Descarga encolada correctamente en Linux.",
                )
              )
                setJobOpen(false);
            }}
          >
            <button
              type="button"
              className="modalclose"
              onClick={() => setJobOpen(false)}
            >
              ×
            </button>
            <small>EJECUCIÓN MANUAL DEL SOCIO</small>
            <h2>
              {job.documentDirection === "ISSUED"
                ? "Descargar comprobantes emitidos"
                : "Descargar comprobantes recibidos"}
            </h2>
            <label>
              Zona
              <select
                value={job.documentDirection}
                onChange={(event) =>
                  setJob({
                    ...job,
                    documentDirection: event.target.value,
                    periodMode:
                      event.target.value === "ISSUED" &&
                      job.periodMode === "YEAR"
                        ? "MONTH"
                        : job.periodMode,
                  })
                }
              >
                <option value="RECEIVED">Recibidos · Compras</option>
                <option value="ISSUED">Emitidos · Ventas</option>
              </select>
            </label>
            <label>
              Período
              <select
                value={job.periodMode}
                onChange={(event) =>
                  setJob({ ...job, periodMode: event.target.value })
                }
              >
                <option value="DAY">Un día</option>
                <option value="WEEK">Una semana</option>
                <option value="MONTH">Mes completo</option>
                {job.documentDirection === "RECEIVED" && (
                  <option value="YEAR">Año completo</option>
                )}
              </select>
            </label>
            <label>
              {job.periodMode === "YEAR"
                ? "Año a descargar"
                : "Fecha de referencia"}
              <input
                required
                type="date"
                value={job.referenceDate}
                onChange={(event) =>
                  setJob({ ...job, referenceDate: event.target.value })
                }
              />
            </label>
            {job.documentDirection === "ISSUED" && (
              <div className="year-warning">
                Emitidos se procesará día por día. El período máximo es un mes.
              </div>
            )}
            {job.periodMode === "YEAR" && (
              <div className="year-warning">
                Se consultarán los 12 meses de {job.referenceDate.slice(0, 4)}.
                La ejecución continuará en segundo plano.
              </div>
            )}
            <div className="modalactions">
              <button
                type="button"
                className="secondary"
                onClick={() => setJobOpen(false)}
              >
                Cancelar
              </button>
              <button className="primary" disabled={busy}>
                Enviar a Linux
              </button>
            </div>
          </form>
        </div>
      )}
      {scheduleOpen && (
        <div
          className="modalback"
          onMouseDown={(event) =>
            event.target === event.currentTarget && setScheduleOpen(false)
          }
        >
          <div className="modal sri-modal">
            <button
              type="button"
              className="modalclose"
              onClick={() => setScheduleOpen(false)}
            >
              ×
            </button>
            <small>AUTOMATIZACIÓN DEL SOCIO</small>
            <h2>Sincronización diaria recomendada</h2>
            <p>
              En la madrugada se consultará el día anterior completo en ambas
              zonas. Si una factura ya existe por su clave de acceso o
              secuencial, AutoFact la actualiza y no crea otra.
            </p>
            <form
              onSubmit={async (event) => {
                event.preventDefault();
                if (
                  await run(
                    () =>
                      call(
                        `/drivers/${driver.id}/sri-downloads/schedules/daily-defaults`,
                        {
                          method: "POST",
                          body: JSON.stringify(dailySchedules),
                        },
                      ),
                    () => "Descarga diaria de recibidos y emitidos activada.",
                  )
                )
                  setScheduleOpen(false);
              }}
            >
              <div className="form-grid">
                <label>
                  Hora de recibidos
                  <input
                    type="time"
                    required
                    value={dailySchedules.receivedTime}
                    onChange={(event) =>
                      setDailySchedules({
                        ...dailySchedules,
                        receivedTime: event.target.value,
                      })
                    }
                  />
                </label>
                <label>
                  Hora de emitidos
                  <input
                    type="time"
                    required
                    value={dailySchedules.issuedTime}
                    onChange={(event) =>
                      setDailySchedules({
                        ...dailySchedules,
                        issuedTime: event.target.value,
                      })
                    }
                  />
                </label>
              </div>
              <div className="year-warning">
                Horario de Ecuador. Por ejemplo, a las 02:00 del 9 de agosto se
                consulta el 8 de agosto ya cerrado.
              </div>
              <div className="modalactions">
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setScheduleOpen(false)}
                >
                  Cancelar
                </button>
                <button className="primary" disabled={busy}>
                  Activar ambas diariamente
                </button>
              </div>
            </form>
            <details className="advanced-schedule">
              <summary>Configuración avanzada por una sola zona</summary>
              <form
                onSubmit={async (event) => {
                  event.preventDefault();
                  const payload = {
                    ...schedule,
                    weekday:
                      schedule.cadence === "WEEKLY" ? schedule.weekday : null,
                    monthDay:
                      schedule.cadence === "MONTHLY" ? schedule.monthDay : null,
                  };
                  if (
                    await run(
                      () =>
                        call(`/drivers/${driver.id}/sri-downloads/schedules`, {
                          method: "POST",
                          body: JSON.stringify(payload),
                        }),
                      () => "Programación guardada correctamente.",
                    )
                  )
                    setScheduleOpen(false);
                }}
              >
                <div className="form-grid">
                  <label>
                    Zona
                    <select
                      value={schedule.documentDirection}
                      onChange={(event) =>
                        setSchedule({
                          ...schedule,
                          documentDirection: event.target.value,
                          periodMode:
                            event.target.value === "ISSUED" &&
                            schedule.periodMode === "YEAR"
                              ? "MONTH"
                              : schedule.periodMode,
                        })
                      }
                    >
                      <option value="RECEIVED">Recibidos · Compras</option>
                      <option value="ISSUED">Emitidos · Ventas</option>
                    </select>
                  </label>
                  <label>
                    Frecuencia
                    <select
                      value={schedule.cadence}
                      onChange={(event) =>
                        setSchedule({
                          ...schedule,
                          cadence: event.target.value,
                        })
                      }
                    >
                      <option value="DAILY">Diaria</option>
                      <option value="WEEKLY">Semanal</option>
                      <option value="MONTHLY">Mensual</option>
                    </select>
                  </label>
                  <label>
                    Período a consultar
                    <select
                      value={schedule.periodMode}
                      onChange={(event) =>
                        setSchedule({
                          ...schedule,
                          periodMode: event.target.value,
                        })
                      }
                    >
                      <option value="DAY">Un día</option>
                      <option value="WEEK">Una semana</option>
                      <option value="MONTH">Un mes</option>
                      {schedule.documentDirection === "RECEIVED" && (
                        <option value="YEAR">Un año</option>
                      )}
                    </select>
                  </label>
                  <label>
                    Hora
                    <input
                      type="time"
                      required
                      value={schedule.localTime}
                      onChange={(event) =>
                        setSchedule({
                          ...schedule,
                          localTime: event.target.value,
                        })
                      }
                    />
                  </label>
                  {schedule.cadence === "WEEKLY" && (
                    <label>
                      Día
                      <select
                        value={schedule.weekday}
                        onChange={(event) =>
                          setSchedule({
                            ...schedule,
                            weekday: Number(event.target.value),
                          })
                        }
                      >
                        <option value={1}>Lunes</option>
                        <option value={2}>Martes</option>
                        <option value={3}>Miércoles</option>
                        <option value={4}>Jueves</option>
                        <option value={5}>Viernes</option>
                        <option value={6}>Sábado</option>
                        <option value={7}>Domingo</option>
                      </select>
                    </label>
                  )}
                  {schedule.cadence === "MONTHLY" && (
                    <label>
                      Día del mes
                      <input
                        type="number"
                        min={1}
                        max={28}
                        value={schedule.monthDay}
                        onChange={(event) =>
                          setSchedule({
                            ...schedule,
                            monthDay: Number(event.target.value),
                          })
                        }
                      />
                    </label>
                  )}
                </div>
                <div className="modalactions">
                  <button className="secondary" disabled={busy}>
                    Guardar solo esta zona
                  </button>
                </div>
              </form>
            </details>
          </div>
        </div>
      )}
    </section>
  );
}

function DriverAutomaticBilling({
  driver,
  reloadTax,
}: {
  driver: any;
  reloadTax: () => Promise<void>;
}) {
  const existing = driver.billingRule;
  const [open, setOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [form, setForm] = useState({
    weekdays: existing?.weekdays || [1, 2, 3, 4, 5],
    localTime: existing?.localTime || "08:00",
    amount: existing ? (existing.amountCents / 100).toFixed(2) : "5.00",
    vatBps: existing?.vatBps ?? driver.cooperative?.defaultVatBps ?? 0,
    description:
      existing?.description ||
      driver.cooperative?.defaultDescription ||
      "Servicio de transporte",
    environment: existing?.environment || "TESTING",
    buyerMode: existing?.buyerMode || "COOPERATIVE",
    repeatWeekly: existing?.repeatWeekly ?? true,
    active: existing?.active ?? false,
    confirmProduction: false,
  });
  const dayNames = ["L", "M", "X", "J", "V", "S", "D"];
  function show() {
    const rule = driver.billingRule;
    setForm({
      weekdays: rule?.weekdays || [1, 2, 3, 4, 5],
      localTime: rule?.localTime || "08:00",
      amount: rule ? (rule.amountCents / 100).toFixed(2) : "5.00",
      vatBps: rule?.vatBps ?? driver.cooperative?.defaultVatBps ?? 0,
      description:
        rule?.description ||
        driver.cooperative?.defaultDescription ||
        "Servicio de transporte",
      environment: rule?.environment || "TESTING",
      buyerMode: rule?.buyerMode || "COOPERATIVE",
      repeatWeekly: rule?.repeatWeekly ?? true,
      active: rule?.active ?? false,
      confirmProduction: false,
    });
    setMessage("");
    setOpen(true);
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    const amountCents = Math.round(Number(form.amount) * 100);
    if (!amountCents || !form.weekdays.length)
      return setMessage("Selecciona los días e ingresa un importe válido.");
    setBusy(true);
    setMessage("");
    try {
      await call(`/drivers/${driver.id}/billing-rule`, {
        method: "PUT",
        headers:
          form.active &&
          form.environment === "PRODUCTION" &&
          form.confirmProduction
            ? { "X-Confirm-Production": "true" }
            : {},
        body: JSON.stringify({
          weekdays: form.weekdays,
          localTime: form.localTime,
          amountCents,
          vatBps: form.vatBps,
          description: form.description,
          environment: form.environment,
          buyerMode: form.buyerMode,
          repeatWeekly: form.repeatWeekly,
          active: form.active,
        }),
      });
      await reloadTax();
      setOpen(false);
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel driver-billing-control compact-driver-billing">
      <div className="compact-section-heading">
        <div className="driver-billing-copy">
          <small>FACTURACIÓN AUTOMÁTICA INDIVIDUAL</small>
          <h2>Emisión programada del socio</h2>
          {existing && <span className="compact-rule-line">{existing.weekdays.map((day: number) => dayNames[day - 1]).join(", ")} · {existing.localTime} · {existing.environment === "PRODUCTION" ? "Producción" : "Pruebas"}</span>}
        </div>
        <span className={`compact-state ${existing?.active ? "active" : "paused"}`}>
          {existing?.active ? "Activa" : existing ? "Pausada" : "Sin configurar"}
        </span>
        <button className="section-toggle" aria-expanded={detailsOpen} onClick={() => setDetailsOpen((value) => !value)}>
          {detailsOpen ? "Ocultar" : "Ver configuración"} <b>{detailsOpen ? "⌃" : "⌄"}</b>
        </button>
      </div>
      {detailsOpen && (
        <div className="compact-section-body">
          <p>Esta regla pertenece únicamente a este socio y no modifica a los demás.</p>
          <div className="driver-billing-summary">
            {existing ? (
              <>
                <b>{existing.buyerMode === "FINAL_CONSUMER" ? "Consumidor final" : driver.cooperative.legalName}</b>
                <small>${(existing.amountCents / 100).toFixed(2)} · IVA {(existing.vatBps / 100).toFixed(0)}%</small>
              </>
            ) : <small>Aún no existe una regla de facturación.</small>}
            <button className="primary" onClick={show}>
              {existing ? "Editar facturación automática" : "Configurar facturación automática"}
            </button>
          </div>
        </div>
      )}
      {open && (
        <div className="modalback">
          <form className="modal schedule-modal" onSubmit={save}>
            <button
              type="button"
              className="modalclose"
              onClick={() => setOpen(false)}
            >
              ×
            </button>
            <small>FACTURACIÓN AUTOMÁTICA · SOCIO INDIVIDUAL</small>
            <h2>{driver.legalName}</h2>
            <p>
              Solo se programará este socio, con su propia firma, ambiente y
              secuencial.
            </p>
            <label>Días de emisión</label>
            <div className="day-picker">
              {dayNames.map((name, index) => (
                <button
                  type="button"
                  key={name}
                  className={
                    form.weekdays.includes(index + 1) ? "selected" : ""
                  }
                  onClick={() =>
                    setForm({
                      ...form,
                      weekdays: form.weekdays.includes(index + 1)
                        ? form.weekdays.filter(
                            (day: number) => day !== index + 1,
                          )
                        : [...form.weekdays, index + 1].sort(),
                    })
                  }
                >
                  {name}
                </button>
              ))}
            </div>
            <div className="form-grid">
              <label>
                Facturar a
                <select
                  value={form.buyerMode}
                  onChange={(event) =>
                    setForm({ ...form, buyerMode: event.target.value })
                  }
                >
                  <option value="COOPERATIVE">
                    {driver.cooperative.legalName}
                  </option>
                  <option value="FINAL_CONSUMER">Consumidor final</option>
                </select>
              </label>
              <label>
                Ambiente
                <select
                  value={form.environment}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      environment: event.target.value,
                      confirmProduction: false,
                    })
                  }
                >
                  <option value="TESTING">Pruebas</option>
                  <option value="PRODUCTION">Producción</option>
                </select>
              </label>
              <label>
                Hora Ecuador
                <input
                  type="time"
                  required
                  value={form.localTime}
                  onChange={(event) =>
                    setForm({ ...form, localTime: event.target.value })
                  }
                />
              </label>
              <label>
                Importe sin IVA
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={form.amount}
                  onChange={(event) =>
                    setForm({ ...form, amount: event.target.value })
                  }
                />
              </label>
              <label>
                IVA
                <select
                  value={form.vatBps}
                  onChange={(event) =>
                    setForm({ ...form, vatBps: Number(event.target.value) })
                  }
                >
                  <option value={0}>0%</option>
                  <option value={1500}>15%</option>
                </select>
              </label>
              <label className="wide">
                Descripción
                <input
                  required
                  value={form.description}
                  onChange={(event) =>
                    setForm({ ...form, description: event.target.value })
                  }
                />
              </label>
            </div>
            <label className="checkline">
              <input
                type="checkbox"
                checked={form.repeatWeekly}
                onChange={(event) =>
                  setForm({ ...form, repeatWeekly: event.target.checked })
                }
              />{" "}
              Repetir semanalmente
            </label>
            <label className="checkline">
              <input
                type="checkbox"
                checked={form.active}
                onChange={(event) =>
                  setForm({
                    ...form,
                    active: event.target.checked,
                    confirmProduction: false,
                  })
                }
              />{" "}
              Activar facturación automática
            </label>
            {form.active && form.environment === "PRODUCTION" && (
              <label className="production-confirm">
                <input
                  type="checkbox"
                  required
                  checked={form.confirmProduction}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      confirmProduction: event.target.checked,
                    })
                  }
                />{" "}
                Confirmo que se emitirán facturas reales en producción.
              </label>
            )}
            {message && <div className="error">{message}</div>}
            <div className="modalactions">
              <button
                type="button"
                className="secondary"
                onClick={() => setOpen(false)}
              >
                Cancelar
              </button>
              <button
                className="primary"
                disabled={busy || !form.weekdays.length}
              >
                {busy ? "Guardando…" : "Guardar programación"}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}

function TaxControlPage({
  data,
  reload,
}: {
  data: any;
  reload: () => Promise<void>;
}) {
  const { driver, expenses, invoices } = data;
  const [receivedFile, setReceivedFile] = useState<File | null>(null),
    [issuedFile, setIssuedFile] = useState<File | null>(null),
    [manualFile, setManualFile] = useState<File | null>(null),
    [importsOpen, setImportsOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const years = Array.from(
    new Set([
      ...expenses.map((row: any) => new Date(row.issuedAt).getFullYear()),
      ...invoices.map((row: any) =>
        new Date(row.authorizedAt || row.createdAt).getFullYear(),
      ),
      new Date().getFullYear(),
    ]),
  ).sort((a: any, b: any) => b - a);
  const [year, setYear] = useState<number>(years[0] as number);
  const purchases = expenses.filter(
    (row: any) => new Date(row.issuedAt).getFullYear() === year,
  );
  const sales = invoices.filter(
    (row: any) =>
      row.environment === "PRODUCTION" &&
      row.status === "AUTHORIZED" &&
      row.authorizedAt &&
      new Date(row.authorizedAt).getFullYear() === year,
  );
  const testSales = invoices.filter(
    (row: any) =>
      row.environment === "TESTING" &&
      row.status === "AUTHORIZED" &&
      new Date(row.authorizedAt || row.createdAt).getFullYear() === year,
  );
  const excludedSales = invoices.filter(
    (row: any) =>
      row.environment === "PRODUCTION" &&
      row.status !== "AUTHORIZED" &&
      new Date(row.createdAt).getFullYear() === year,
  );
  // El mes solo acota las tablas. Los indicadores y la evolución mensual siguen
  // mostrando el año completo, que es lo que dan sentido a comparar los meses.
  const [month, setMonth] = useState<number>(0);
  const monthNames = [
    "Enero",
    "Febrero",
    "Marzo",
    "Abril",
    "Mayo",
    "Junio",
    "Julio",
    "Agosto",
    "Septiembre",
    "Octubre",
    "Noviembre",
    "Diciembre",
  ];
  const inMonth = (value: any) =>
    !month || new Date(value).getMonth() === month - 1;
  const salesShown = sales.filter((row: any) =>
    inMonth(row.authorizedAt || row.createdAt),
  );
  const testSalesShown = testSales.filter((row: any) =>
    inMonth(row.authorizedAt || row.createdAt),
  );
  const purchasesShown = purchases.filter((row: any) => inMonth(row.issuedAt));
  const periodLabelText = month
    ? `${monthNames[month - 1]} ${year}`
    : String(year);
  const purchaseTotal = purchases.reduce(
      (sum: number, row: any) => sum + row.totalCents,
      0,
    ),
    salesTotal = sales.reduce(
      (sum: number, row: any) => sum + row.totalCents,
      0,
    ),
    purchaseVat = purchases.reduce(
      (sum: number, row: any) => sum + row.vatCents,
      0,
    ),
    salesVat = sales.reduce((sum: number, row: any) => sum + row.vatCents, 0);
  const elapsedMonths =
    year === new Date().getFullYear() ? new Date().getMonth() + 1 : 12;
  const projectedSales = Math.round(
    (salesTotal / Math.max(1, elapsedMonths)) * 12,
  );
  const months = [
    "Ene",
    "Feb",
    "Mar",
    "Abr",
    "May",
    "Jun",
    "Jul",
    "Ago",
    "Sep",
    "Oct",
    "Nov",
    "Dic",
  ].map((name, index) => ({
    name,
    purchases: purchases
      .filter((row: any) => new Date(row.issuedAt).getMonth() === index)
      .reduce((sum: number, row: any) => sum + row.totalCents, 0),
    sales: sales
      .filter(
        (row: any) =>
          new Date(row.authorizedAt || row.createdAt).getMonth() === index,
      )
      .reduce((sum: number, row: any) => sum + row.totalCents, 0),
  }));
  const days = Array.from({ length: month ? new Date(year, month, 0).getDate() : 0 }, (_, index) => ({
    name: String(index + 1),
    purchases: purchasesShown.filter((row: any) => new Date(row.issuedAt).getDate() === index + 1).reduce((sum: number, row: any) => sum + row.totalCents, 0),
    sales: salesShown.filter((row: any) => new Date(row.authorizedAt || row.createdAt).getDate() === index + 1).reduce((sum: number, row: any) => sum + row.totalCents, 0),
  }));
  const chartRows = month ? days : months;
  const maxMonth = Math.max(
    1,
    ...chartRows.flatMap((item) => [item.purchases, item.sales]),
  );
  async function upload(
    path: string,
    file: File | null,
    form: HTMLFormElement,
    kind: "received" | "issued" | "manual",
  ) {
    if (!file) return;
    setBusy(true);
    setMessage("");
    const body = new FormData();
    if (kind === "received") body.append("driverId", driver.id);
    body.append("file", file);
    try {
      const result = await call(path, { method: "POST", body });
      form.reset();
      setReceivedFile(null);
      setIssuedFile(null);
      setManualFile(null);
      setMessage(
        kind === "manual"
          ? `Excel: ${result.purchases} compras, ${result.sales} ventas y ${result.duplicates} duplicados.`
          : `${result.imported} comprobantes importados y ${result.duplicates} duplicados.`,
      );
      await reload();
    } catch (error) {
      const reason = (error as Error).message;
      if (kind === "received" && reason.includes("Ventas emitidas")) {
        try {
          const issuedBody = new FormData();
          issuedBody.append("file", file);
          const result = await call(`/drivers/${driver.id}/invoices/report`, {
            method: "POST",
            body: issuedBody,
          });
          form.reset();
          setReceivedFile(null);
          setMessage(
            `Detectado como ventas: ${result.imported} importadas y ${result.duplicates} duplicadas.`,
          );
          await reload();
        } catch (caught) {
          setMessage((caught as Error).message);
        }
      } else setMessage(reason);
    } finally {
      setBusy(false);
    }
  }
  async function downloadTemplate() {
    const token = localStorage.getItem("token");
    const response = await fetch(
      `${API}/drivers/${driver.id}/manual-template.xlsx`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    );
    if (!response.ok) return setMessage("No se pudo descargar la plantilla");
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `plantilla-facturas-${driver.ruc}.xlsx`;
    anchor.click();
    URL.revokeObjectURL(url);
  }
  async function downloadFinancialPdf() {
    const token = localStorage.getItem("token");
    const response = await fetch(
      `${API}/drivers/${driver.id}/financial-report.pdf`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    );
    if (!response.ok)
      return setMessage("No se pudo generar el informe financiero");
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `resumen-financiero-${driver.ruc}.pdf`;
    anchor.click();
    URL.revokeObjectURL(url);
  }
  async function downloadFinancialExcel() {
    const token = localStorage.getItem("token");
    const response = await fetch(
      `${API}/drivers/${driver.id}/financial-report.xlsx?year=${year}&month=${month}`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    );
    if (!response.ok) return setMessage("No se pudo generar el Excel");
    const disposition = response.headers.get("content-disposition") || "";
    const filename = disposition.match(/filename="([^"]+)"/)?.[1] || `control-tributario-${driver.ruc}-${year}${month ? `-${month}` : ""}.xlsx`;
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  }
  async function downloadExpenseXml(expense: any) {
    const token = localStorage.getItem("token");
    const response = await fetch(
      `${API}/drivers/${driver.id}/expenses/${expense.id}/xml`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    );
    if (!response.ok) return setMessage("No se pudo descargar el XML");
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${expense.documentNumber || expense.accessKey}.xml`;
    anchor.click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="tax-page">
      <div className="tax-toolbar">
        <div>
          <a href={`?view=drivers&cooperativeId=${driver.cooperativeId}`}>
            ← Volver a socios
          </a>
          <h2>{driver.legalName}</h2>
          <span>
            {driver.ruc} · {driver.cooperative.legalName}
          </span>
        </div>
        <div className="tax-toolbar-actions">
          <button className="primary" onClick={downloadFinancialPdf}>
            Descargar informe PDF
          </button>
          <button className="excel-download-button" onClick={downloadFinancialExcel}>
            Descargar Excel
          </button>
          <button className="import-open-button" onClick={() => setImportsOpen(true)}>
            Cargar información
          </button>
          <label>
            Año
            <select
              value={year}
              onChange={(event) => setYear(Number(event.target.value))}
            >
              {years.map((item: any) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <label>
            Mes
            <select
              value={month}
              onChange={(event) => setMonth(Number(event.target.value))}
            >
              <option value={0}>Todo el año</option>
              {monthNames.map((name, index) => (
                <option key={name} value={index + 1}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
      <DriverAutomaticBilling driver={driver} reloadTax={reload} />
      <DriverSriControls driver={driver} reloadTax={reload} />
      <section className="tax-kpis">
        <article>
          <span>Ventas autorizadas</span>
          <b>${(salesTotal / 100).toFixed(2)}</b>
          <small>{sales.length} facturas SRI</small>
        </article>
        <article>
          <span>Compras recibidas</span>
          <b>${(purchaseTotal / 100).toFixed(2)}</b>
          <small>{purchases.length} facturas</small>
        </article>
        <article>
          <span>Balance</span>
          <b>${((salesTotal - purchaseTotal) / 100).toFixed(2)}</b>
          <small>Ventas autorizadas menos compras</small>
        </article>
        <article>
          <span>IVA estimado</span>
          <b>${((salesVat - purchaseVat) / 100).toFixed(2)}</b>
          <small>IVA autorizado menos IVA compras</small>
        </article>
        <article>
          <span>Proyección anual</span>
          <b>${(projectedSales / 100).toFixed(2)}</b>
          <small>Según ventas autorizadas</small>
        </article>
      </section>
      <section className="panel tax-chart">
        <div className="tablehead">
          <h2>{month ? `Evolución diaria · ${monthNames[month - 1]} ${year}` : `Evolución mensual ${year}`}</h2>
          <span>Ventas y compras</span>
        </div>
        <div className={`month-chart${month ? " daily-chart" : ""}`} style={{ gridTemplateColumns: `repeat(${chartRows.length}, minmax(${month ? 34 : 50}px, 1fr))` }}>
          {chartRows.map((chartItem) => (
            <div className="month" key={chartItem.name}>
              <div className="bars">
                <i
                  className="sales-bar"
                  style={{
                    height: `${Math.max(2, (chartItem.sales / maxMonth) * 130)}px`,
                  }}
                  title={`Ventas $${(chartItem.sales / 100).toFixed(2)}`}
                ></i>
                <i
                  className="purchase-bar"
                  style={{
                    height: `${Math.max(2, (chartItem.purchases / maxMonth) * 130)}px`,
                  }}
                  title={`Compras $${(chartItem.purchases / 100).toFixed(2)}`}
                ></i>
              </div>
              <b>{chartItem.name}</b>
            </div>
          ))}
        </div>
        <div className="chart-legend">
          <span>■ Ventas</span>
          <span>■ Compras</span>
        </div>
      </section>
      {importsOpen && (
        <div
          className="modalback"
          onMouseDown={(event) =>
            event.target === event.currentTarget &&
            !busy &&
            setImportsOpen(false)
          }
        >
          <section className="modal company-modal import-company-modal">
            <button
              type="button"
              className="modalclose"
              disabled={busy}
              onClick={() => setImportsOpen(false)}
            >
              ×
            </button>
            <small>CARGA MANUAL</small>
            <h2>Importar compras y ventas</h2>
            <p>
              Seleccione el origen. Los archivos se validan antes de incorporarse
              y no se crean registros duplicados.
            </p>
            <div className="tax-imports">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              upload(
                "/expenses/xml",
                receivedFile,
                event.currentTarget,
                "received",
              );
            }}
          >
            <b>Reporte SRI recibido</b>
            <input
              type="file"
              accept=".txt,.xml,text/plain,application/xml,text/xml"
              required
              onChange={(event) =>
                setReceivedFile(event.target.files?.[0] || null)
              }
            />
            <button className="primary" disabled={busy || !receivedFile}>
              Importar compras
            </button>
          </form>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              upload(
                `/drivers/${driver.id}/invoices/report`,
                issuedFile,
                event.currentTarget,
                "issued",
              );
            }}
          >
            <b>Reporte SRI emitido</b>
            <small>Reporte .txt o factura individual .xml</small>
            <input
              type="file"
              accept=".txt,.xml,text/plain,application/xml,text/xml"
              required
              onChange={(event) =>
                setIssuedFile(event.target.files?.[0] || null)
              }
            />
            <button className="primary" disabled={busy || !issuedFile}>
              Importar ventas
            </button>
          </form>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              upload(
                `/drivers/${driver.id}/manual-import`,
                manualFile,
                event.currentTarget,
                "manual",
              );
            }}
          >
            <b>Excel manual</b>
            <button
              type="button"
              className="secondary"
              onClick={downloadTemplate}
            >
              Descargar plantilla
            </button>
            <input
              type="file"
              accept=".xlsx"
              required
              onChange={(event) =>
                setManualFile(event.target.files?.[0] || null)
              }
            />
            <button className="primary" disabled={busy || !manualFile}>
              Cargar Excel
            </button>
          </form>
            </div>
            {message && (
          <div
            className={
              message.includes("import") || message.includes("Excel")
                ? "notice"
                : "error"
            }
          >
            {message}
          </div>
            )}
            <div className="modalactions">
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => setImportsOpen(false)}
              >
                Cerrar
              </button>
            </div>
          </section>
        </div>
      )}
      <DriverDocumentTables
        driver={driver}
        sales={salesShown}
        testSales={testSalesShown}
        purchases={purchasesShown}
        periodLabel={periodLabelText}
        setMessage={setMessage}
      />
    </div>
  );
}
function InformationAction({ driver }: { driver: any }) {
  const [open, setOpen] = useState(false),
    [receivedFile, setReceivedFile] = useState<File | null>(null),
    [issuedFile, setIssuedFile] = useState<File | null>(null),
    [manualFile, setManualFile] = useState<File | null>(null),
    [expenses, setExpenses] = useState<any[]>([]),
    [issued, setIssued] = useState<any[]>([]),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  async function load() {
    const [allExpenses, allIssued] = await Promise.all([
      call("/expenses"),
      call("/invoices"),
    ]);
    setExpenses(allExpenses.filter((item: any) => item.driverId === driver.id));
    setIssued(allIssued.filter((item: any) => item.driverId === driver.id));
  }
  async function show() {
    setOpen(true);
    setMessage("");
    try {
      await load();
    } catch (error) {
      setMessage((error as Error).message);
    }
  }
  async function uploadReceived(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!receivedFile) return;
    const form = event.currentTarget;
    const selectedFile = receivedFile;
    setBusy(true);
    setMessage("");
    const body = new FormData();
    body.append("driverId", driver.id);
    body.append("file", selectedFile);
    try {
      const result = await call("/expenses/xml", { method: "POST", body });
      form.reset();
      setReceivedFile(null);
      setMessage(
        `Recibidas: ${result.imported} importadas y ${result.duplicates} duplicadas.`,
      );
      await load();
    } catch (error) {
      const reason = (error as Error).message;
      if (reason.includes("Ventas emitidas")) {
        try {
          const issuedBody = new FormData();
          issuedBody.append("file", selectedFile);
          const result = await call(`/drivers/${driver.id}/invoices/report`, {
            method: "POST",
            body: issuedBody,
          });
          form.reset();
          setReceivedFile(null);
          setMessage(
            `El archivo fue detectado como ventas emitidas: ${result.imported} importadas y ${result.duplicates} duplicadas.`,
          );
          await load();
        } catch (issuedError) {
          setMessage((issuedError as Error).message);
        }
      } else setMessage(reason);
    } finally {
      setBusy(false);
    }
  }
  async function uploadIssued(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!issuedFile) return;
    const form = event.currentTarget;
    setBusy(true);
    setMessage("");
    const body = new FormData();
    body.append("file", issuedFile);
    const extension = issuedFile.name.toLowerCase().split(".").pop();
    const path =
      extension === "xml"
        ? "/invoices/xml"
        : `/drivers/${driver.id}/invoices/report`;
    try {
      const result = await call(path, { method: "POST", body });
      form.reset();
      setIssuedFile(null);
      setMessage(
        `Emitidas: ${result.imported} importadas y ${result.duplicates} duplicadas.`,
      );
      await load();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function downloadTemplate() {
    setMessage("");
    try {
      const token = localStorage.getItem("token");
      const response = await fetch(
        `${API}/drivers/${driver.id}/manual-template.xlsx`,
        { headers: token ? { Authorization: `Bearer ${token}` } : {} },
      );
      if (!response.ok)
        throw new Error(
          (await response.json()).message ||
            "No se pudo descargar la plantilla",
        );
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `plantilla-facturas-${driver.ruc}.xlsx`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setMessage((error as Error).message);
    }
  }
  async function uploadManual(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!manualFile) return;
    const form = event.currentTarget;
    setBusy(true);
    setMessage("");
    const body = new FormData();
    body.append("file", manualFile);
    try {
      const result = await call(`/drivers/${driver.id}/manual-import`, {
        method: "POST",
        body,
      });
      form.reset();
      setManualFile(null);
      setMessage(
        `Excel importado: ${result.purchases} compras, ${result.sales} ventas y ${result.duplicates} duplicados.`,
      );
      await load();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const receivedTotal = expenses.reduce((sum, row) => sum + row.totalCents, 0);
  const issuedTotal = issued.reduce((sum, row) => sum + row.totalCents, 0);
  return (
    <>
      <button className="linkbutton" onClick={show}>
        Control tributario
      </button>
      {open && (
        <div
          className="modalback"
          onMouseDown={(event) =>
            event.target === event.currentTarget && setOpen(false)
          }
        >
          <div className="modal information-modal">
            <button
              type="button"
              className="modalclose"
              onClick={() => setOpen(false)}
            >
              ×
            </button>
            <small>CONTROL TRIBUTARIO DEL CONDUCTOR</small>
            <h2>{driver.legalName}</h2>
            <p>
              Esta información pertenece únicamente al conductor con cédula o
              RUC <b>{driver.ruc}</b>. La cooperativa no se usa para validar
              estos reportes.
            </p>
            <div className="import-grid">
              <form className="import-card" onSubmit={uploadReceived}>
                <h3>Facturas recibidas · Compras</h3>
                <p>
                  Reporte TXT o factura XML donde el conductor figura como
                  receptor.
                </p>
                <input
                  required
                  type="file"
                  accept=".txt,.xml,text/plain,application/xml,text/xml"
                  onChange={(event) =>
                    setReceivedFile(event.target.files?.[0] || null)
                  }
                />
                <button className="primary" disabled={busy || !receivedFile}>
                  Importar compras recibidas
                </button>
              </form>
              <form className="import-card" onSubmit={uploadIssued}>
                <h3>Facturas emitidas · Ventas</h3>
                <p>
                  Reporte TXT o factura XML donde el conductor figura como
                  emisor.
                </p>
                <input
                  required
                  type="file"
                  accept=".txt,.xml,text/plain,application/xml,text/xml"
                  onChange={(event) =>
                    setIssuedFile(event.target.files?.[0] || null)
                  }
                />
                <button className="primary" disabled={busy || !issuedFile}>
                  Importar ventas emitidas
                </button>
                <small>
                  Las facturas creadas aquí aparecen automáticamente.
                </small>
              </form>
            </div>
            <section className="manual-excel">
              <div>
                <h3>Facturas manuales en Excel</h3>
                <p>
                  Descarga la plantilla, elimina los ejemplos, registra compras
                  y ventas y vuelve a cargarla. Las ventas pueden usar otros
                  establecimientos y puntos de emisión.
                </p>
                <button
                  type="button"
                  className="secondary"
                  onClick={downloadTemplate}
                >
                  Descargar plantilla Excel
                </button>
              </div>
              <form onSubmit={uploadManual}>
                <input
                  required
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  onChange={(event) =>
                    setManualFile(event.target.files?.[0] || null)
                  }
                />
                <button className="primary" disabled={busy || !manualFile}>
                  {busy ? "Importando…" : "Cargar Excel completado"}
                </button>
              </form>
            </section>
            {message && (
              <div
                className={
                  message.includes("importad") || message.includes("duplicad")
                    ? "notice"
                    : "error"
                }
              >
                {message}
              </div>
            )}
            <div className="balance-cards">
              <div>
                <span>Compras recibidas</span>
                <b>${(receivedTotal / 100).toFixed(2)}</b>
                <small>{expenses.length} comprobantes</small>
              </div>
              <div>
                <span>Ventas emitidas</span>
                <b>${(issuedTotal / 100).toFixed(2)}</b>
                <small>{issued.length} comprobantes</small>
              </div>
              <div>
                <span>Balance del conductor</span>
                <b>${((issuedTotal - receivedTotal) / 100).toFixed(2)}</b>
                <small>Ventas menos compras</small>
              </div>
            </div>
            <div className="modalactions">
              <button className="secondary" onClick={() => setOpen(false)}>
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
function nextScheduledDate(rule: any) {
  if (!rule?.active) return null;
  const [hour, minute] = rule.localTime.split(":").map(Number);
  const ec = new Date(Date.now() - 5 * 3600_000);
  const currentMinutes = ec.getUTCHours() * 60 + ec.getUTCMinutes();
  const currentDay = ec.getUTCDay() || 7;
  for (let offset = 0; offset <= 7; offset += 1) {
    const weekday = ((currentDay - 1 + offset) % 7) + 1;
    if (
      !rule.weekdays.includes(weekday) ||
      (offset === 0 && hour * 60 + minute <= currentMinutes)
    )
      continue;
    const date = new Date(
      Date.UTC(
        ec.getUTCFullYear(),
        ec.getUTCMonth(),
        ec.getUTCDate() + offset,
        hour + 5,
        minute,
      ),
    );
    return date;
  }
  return null;
}
function DriverSchedule({
  rule,
  billingMode = "PRODUCTION",
}: {
  rule: any;
  billingMode?: "TESTING" | "PRODUCTION" | "INACTIVE";
}) {
  if (billingMode === "INACTIVE")
    return (
      <div className="next-run paused">
        <b>Facturación inactiva</b>
        <span>No se emitirán comprobantes</span>
      </div>
    );
  if (!rule)
    return (
      <div className="next-run none">
        <b>Sin programación</b>
        <span>Configúrala en Cooperativas</span>
      </div>
    );
  if (!rule.active)
    return (
      <div className="next-run paused">
        <b>Programación pausada</b>
        <span>{rule.localTime} · hora Ecuador</span>
      </div>
    );
  const next = nextScheduledDate(rule);
  return (
    <div
      className={`next-run active ${billingMode === "TESTING" ? "testing" : ""}`}
    >
      <b>
        {next
          ? next.toLocaleString("es-EC", {
              timeZone: "America/Guayaquil",
              weekday: "short",
              day: "2-digit",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
            })
          : "Pendiente"}
      </b>
      <span>
        {billingMode === "TESTING" ? "SRI PRUEBAS · " : "SRI PRODUCCIÓN · "}$
        {(rule.amountCents / 100).toFixed(2)} · IVA {rule.vatBps / 100}%
      </span>
    </div>
  );
}
function DriverBillingMode({
  driver,
  reload,
}: {
  driver: any;
  reload: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const mode = (driver.billingMode || "PRODUCTION") as
    "TESTING" | "PRODUCTION" | "INACTIVE";
  const nextMode = (
    {
      TESTING: "PRODUCTION",
      PRODUCTION: "INACTIVE",
      INACTIVE: "TESTING",
    } as const
  )[mode];
  const labels = {
    TESTING: "Pruebas",
    PRODUCTION: "Producción",
    INACTIVE: "Inactivo",
  } as const;
  async function change(billingMode: "TESTING" | "PRODUCTION" | "INACTIVE") {
    if (billingMode === mode) return;
    if (
      billingMode === "PRODUCTION" &&
      !window.confirm(
        "¿Activar SRI PRODUCCIÓN para este socio? Las próximas facturas serán reales y tendrán validez tributaria.",
      )
    )
      return;
    setBusy(true);
    try {
      await call(`/drivers/${driver.id}/billing-mode`, {
        method: "PATCH",
        headers:
          billingMode === "PRODUCTION"
            ? { "X-Confirm-Production": "true" }
            : {},
        body: JSON.stringify({ billingMode }),
      });
      await reload();
    } catch (caught) {
      window.alert((caught as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      disabled={busy}
      className={`driver-mode-button ${mode.toLowerCase()}`}
      title={`Estado actual: ${labels[mode]}. Clic para cambiar a ${labels[nextMode]}.`}
      aria-label={`Estado ${labels[mode]}; cambiar a ${labels[nextMode]}`}
      onClick={() => change(nextMode)}
    >
      <span className="driver-mode-dot" />
      {busy ? "Cambiando…" : labels[mode]}
      <span className="driver-mode-arrow">›</span>
    </button>
  );
}
function EditDriverAction({
  driver,
  reload,
}: {
  driver: any;
  reload: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [form, setForm] = useState({
    establishment: driver.establishment,
    emissionPoint: driver.emissionPoint,
    nextSequence: driver.nextSequence,
    email: driver.email || "",
  });
  const last = driver.invoices?.[0];
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await call(`/drivers/${driver.id}/emission-config`, {
        method: "PUT",
        body: JSON.stringify({
          ...form,
          nextSequence: Number(form.nextSequence),
        }),
      });
      setOpen(false);
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className="linkbutton"
        onClick={() => {
          setForm({
            establishment: driver.establishment,
            emissionPoint: driver.emissionPoint,
            nextSequence: driver.nextSequence,
            email: driver.email || "",
          });
          setError("");
          setOpen(true);
        }}
      >
        Editar
      </button>
      {open && (
        <div
          className="modalback"
          onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}
        >
          <form className="modal driver-edit-modal" onSubmit={submit}>
            <button
              type="button"
              className="modalclose"
              onClick={() => setOpen(false)}
            >
              ×
            </button>
            <small>CONFIGURACIÓN DE EMISIÓN Y CONTACTO</small>
            <h2>{driver.legalName}</h2>
            <p>
              El secuencial se valida contra el historial local de comprobantes
              enviados al SRI. Nunca puede retroceder ni reutilizarse.
            </p>
            <div className="sequence-status">
              <div>
                <span>Última factura registrada</span>
                <b>
                  {last
                    ? `${last.establishment}-${last.emissionPoint}-${String(last.sequence).padStart(9, "0")}`
                    : "Ninguna"}
                </b>
              </div>
              <div>
                <span>Próxima factura</span>
                <b>
                  {form.establishment}-{form.emissionPoint}-
                  {String(form.nextSequence || 0).padStart(9, "0")}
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
                  value={form.establishment}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      establishment: e.target.value.replace(/\D/g, ""),
                    })
                  }
                />
              </label>
              <label>
                Punto de emisión
                <input
                  required
                  pattern="[0-9]{3}"
                  maxLength={3}
                  value={form.emissionPoint}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      emissionPoint: e.target.value.replace(/\D/g, ""),
                    })
                  }
                />
              </label>
              <label className="wide">
                Próximo secuencial
                <input
                  required
                  type="number"
                  min="1"
                  step="1"
                  value={form.nextSequence}
                  onChange={(e) =>
                    setForm({ ...form, nextSequence: Number(e.target.value) })
                  }
                />
              </label>
              <label className="wide">
                Correo para comprobantes, alertas y acceso móvil
                <input
                  required
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  placeholder="socio@gmail.com"
                />
              </label>
            </div>
            <DriverSchedule
          rule={driver.billingRule}
              billingMode={driver.billingMode || "PRODUCTION"}
            />
            {error && <div className="error">{error}</div>}
            <div className="modalactions">
              <button
                type="button"
                className="secondary"
                onClick={() => setOpen(false)}
              >
                Cancelar
              </button>
              <button className="primary" disabled={busy}>
                {busy ? "Validando…" : "Validar y guardar"}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
function SignatureAction({
  driver,
  reload,
}: {
  driver: any;
  reload: () => Promise<void>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const signature = driver.signatures?.[0];
  const expiring =
    signature &&
    new Date(signature.expiresAt).getTime() - Date.now() <= 30 * 24 * 3600_000;
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [details, setDetails] = useState<any>(null);
  function resetValidation() {
    setDetails(null);
    setError("");
  }
  async function validate() {
    if (!formRef.current?.reportValidity()) return;
    setBusy(true);
    setError("");
    try {
      const result = await call(`/drivers/${driver.id}/signatures/validate`, {
        method: "POST",
        body: new FormData(formRef.current),
      });
      setDetails(result);
    } catch (e) {
      setDetails(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!details) {
      setError("Primero debes validar el archivo y la contraseña.");
      return;
    }
    setBusy(true);
    setError("");
    const fd = new FormData(e.currentTarget);
    try {
      await call(`/drivers/${driver.id}/signatures`, {
        method: "POST",
        body: fd,
      });
      setOpen(false);
      setDetails(null);
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="signature-action">
      {(!signature || expiring) && (
        <button
          className={`linkbutton ${expiring ? "signature-expiring" : ""}`}
          onClick={() => setOpen(true)}
        >
          {signature ? "Renovar firma" : "Cargar firma"}
        </button>
      )}
      {open && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <form ref={formRef} className="signature-modal" onSubmit={submit}>
            <div className="modal-header">
              <div>
                <small>FIRMA ELECTRÓNICA</small>
                <h2>{driver.legalName}</h2>
              </div>
              <button
                type="button"
                className="modal-close"
                aria-label="Cerrar"
                onClick={() => setOpen(false)}
              >
                ×
              </button>
            </div>
            <p>
              Selecciona el certificado e ingresa la contraseña. El sistema
              verificará identidad, clave privada y vigencia.
            </p>
            <label>
              Archivo del certificado (.p12 o .pfx)
              <input
                required
                name="file"
                type="file"
                accept=".p12,.pfx,application/x-pkcs12"
                onChange={resetValidation}
              />
            </label>
            <label>
              Contraseña de la firma
              <input
                required
                name="password"
                type="password"
                autoComplete="new-password"
                onChange={resetValidation}
              />
            </label>
            <button
              type="button"
              className="validate-button"
              disabled={busy}
              onClick={validate}
            >
              {busy ? "Validando…" : "Validar firma"}
            </button>
            {details && (
              <div className="certificate-result">
                <b>Firma válida</b>
                <span>
                  <strong>Titular:</strong> {details.subject}
                </span>
                <span>
                  <strong>Emisor:</strong> {details.issuer}
                </span>
                <span>
                  <strong>Válida desde:</strong>{" "}
                  {new Date(details.validFrom).toLocaleDateString("es-EC")}
                </span>
                <span>
                  <strong>Caduca:</strong>{" "}
                  {new Date(details.expiresAt).toLocaleDateString("es-EC")}
                </span>
              </div>
            )}
            {error && <div className="error">{error}</div>}
            <div className="modal-actions">
              <button
                type="button"
                className="secondary"
                onClick={() => setOpen(false)}
              >
                Cancelar
              </button>
              <button className="primary" disabled={busy || !details}>
                {busy ? "Guardando…" : "Guardar firma"}
              </button>
            </div>
            <small className="security-note">
              La firma solo se guarda después de validarla y se almacena
              cifrada.
            </small>
          </form>
        </div>
      )}
    </span>
  );
}

function CompanySignatureAction({
  cooperative,
  reload,
}: {
  cooperative: any;
  reload: () => Promise<void>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const signature = cooperative.signatures?.[0];
  const expiring =
    signature &&
    new Date(signature.expiresAt).getTime() - Date.now() <= 30 * 24 * 3600_000;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [details, setDetails] = useState<any>(null);

  function resetValidation() {
    setDetails(null);
    setError("");
  }

  async function validate() {
    if (!formRef.current?.reportValidity()) return;
    setBusy(true);
    setError("");
    try {
      setDetails(
        await call(`/cooperatives/${cooperative.id}/signatures/validate`, {
          method: "POST",
          body: new FormData(formRef.current),
        }),
      );
    } catch (caught) {
      setDetails(null);
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!details)
      return setError("Primero debes validar el archivo y la contraseña.");
    setBusy(true);
    setError("");
    try {
      await call(`/cooperatives/${cooperative.id}/signatures`, {
        method: "POST",
        body: new FormData(event.currentTarget),
      });
      setOpen(false);
      setDetails(null);
      await reload();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="signature-action">
      <button
        className={`linkbutton ${expiring ? "signature-expiring" : ""}`}
        onClick={() => {
          resetValidation();
          setOpen(true);
        }}
      >
        {signature ? "Renovar firma" : "Cargar firma"}
      </button>
      {open && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(event) =>
            event.target === event.currentTarget && setOpen(false)
          }
        >
          <form ref={formRef} className="signature-modal" onSubmit={submit}>
            <div className="modal-header">
              <div>
                <small>FIRMA ELECTRÓNICA DE LA EMPRESA</small>
                <h2>{cooperative.legalName}</h2>
              </div>
              <button
                type="button"
                className="modal-close"
                aria-label="Cerrar"
                onClick={() => setOpen(false)}
              >
                ×
              </button>
            </div>
            <p>
              Selecciona el certificado de la empresa. El sistema comprobará que
              pertenece al RUC <b>{cooperative.ruc}</b> antes de cifrarlo.
            </p>
            <label>
              Archivo del certificado (.p12 o .pfx)
              <input
                required
                name="file"
                type="file"
                accept=".p12,.pfx,application/x-pkcs12"
                onChange={resetValidation}
              />
            </label>
            <label>
              Contraseña de la firma
              <input
                required
                name="password"
                type="password"
                autoComplete="new-password"
                onChange={resetValidation}
              />
            </label>
            <button
              type="button"
              className="validate-button"
              disabled={busy}
              onClick={validate}
            >
              {busy ? "Validando…" : "Validar firma"}
            </button>
            {details && (
              <div className="certificate-result">
                <b>Firma válida</b>
                <span>
                  <strong>Titular:</strong> {details.subject}
                </span>
                <span>
                  <strong>Emisor:</strong> {details.issuer}
                </span>
                <span>
                  <strong>Válida desde:</strong>{" "}
                  {new Date(details.validFrom).toLocaleDateString("es-EC")}
                </span>
                <span>
                  <strong>Caduca:</strong>{" "}
                  {new Date(details.expiresAt).toLocaleDateString("es-EC")}
                </span>
              </div>
            )}
            {error && <div className="error">{error}</div>}
            <div className="modal-actions">
              <button
                type="button"
                className="secondary"
                onClick={() => setOpen(false)}
              >
                Cancelar
              </button>
              <button className="primary" disabled={busy || !details}>
                {busy ? "Guardando…" : "Guardar firma"}
              </button>
            </div>
            <small className="security-note">
              La firma de la empresa es independiente de las firmas de sus
              socios.
            </small>
          </form>
        </div>
      )}
    </span>
  );
}

function ManualInvoiceAction({ driver }: { driver: any }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<any>(null);
  const [productionConfirmed, setProductionConfirmed] = useState(false);
  const [form, setForm] = useState({
    description: "Servicio de transporte",
    amount: "5.00",
    vatBps: 0,
  });
  const environment =
    driver.billingMode === "TESTING" ? "TESTING" : "PRODUCTION";
  const production = environment === "PRODUCTION";
  const enabled =
    driver.status === "ACTIVE" &&
    driver.billingMode !== "INACTIVE" &&
    driver.signatures?.some((signature: any) => signature.status === "VALID");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const invoice = await call("/invoices/manual", {
        method: "POST",
        headers: {
          "Idempotency-Key": idempotencyKey(),
          ...(production ? { "X-Confirm-Production": "true" } : {}),
        },
        body: JSON.stringify({
          driverId: driver.id,
          description: form.description,
          subtotalCents: Math.round(Number(form.amount) * 100),
          vatBps: form.vatBps,
          environment,
        }),
      });
      setResult(invoice);
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="signature-action">
      <button
        className="invoice-row-button"
        disabled={!enabled}
        title={
          enabled
            ? `Emitir una factura en ${production ? "producción" : "pruebas"}`
            : driver.billingMode === "INACTIVE"
              ? "La facturación está inactiva"
              : "Requiere conductor activo y firma válida"
        }
        onClick={() => setOpen(true)}
      >
        Facturar manual
      </button>
      {open && (
        <div className="modal-backdrop manual-invoice-backdrop">
          <form
            className="signature-modal manual-invoice-modal"
            onSubmit={submit}
          >
            <div className="modal-header">
              <div>
                <small>
                  FACTURACIÓN MANUAL · SRI{" "}
                  {production ? "PRODUCCIÓN" : "PRUEBAS"}
                </small>
                <h2>{driver.legalName}</h2>
              </div>
              <button
                type="button"
                className="modal-close"
                onClick={() => setOpen(false)}
              >
                ×
              </button>
            </div>
            {!result ? (
              <>
                {production ? (
                  <div className="production-warning">
                    <b>Factura tributaria real</b>
                    <span>
                      Se enviará al ambiente de producción del SRI y tendrá
                      validez legal.
                    </span>
                  </div>
                ) : (
                  <div className="testing-notice">
                    <b>COMPROBANTE DE PRUEBA</b>
                    <span>
                      Se firmará y enviará a los servicios de recepción y
                      autorización del ambiente de pruebas del SRI. No tendrá
                      validez tributaria.
                    </span>
                  </div>
                )}
                <p>
                  La factura se emitirá inmediatamente a la cooperativa{" "}
                  {driver.cooperative?.legalName}.
                </p>
                <label>
                  Descripción del servicio
                  <input
                    required
                    value={form.description}
                    onChange={(event) =>
                      setForm({ ...form, description: event.target.value })
                    }
                  />
                </label>
                <div className="manual-invoice-grid">
                  <label>
                    Importe sin IVA ($)
                    <input
                      required
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={form.amount}
                      onChange={(event) =>
                        setForm({ ...form, amount: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    IVA
                    <select
                      value={form.vatBps}
                      onChange={(event) =>
                        setForm({ ...form, vatBps: Number(event.target.value) })
                      }
                    >
                      <option value={0}>0%</option>
                      <option value={1500}>15%</option>
                    </select>
                  </label>
                </div>
                {production && (
                  <label className="production-confirm">
                    <input
                      type="checkbox"
                      checked={productionConfirmed}
                      onChange={(event) =>
                        setProductionConfirmed(event.target.checked)
                      }
                    />
                    <span>
                      Confirmo que los datos y el valor son reales y autorizo la
                      emisión en producción.
                    </span>
                  </label>
                )}
                {error && <div className="error">{error}</div>}
                <div className="modal-actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setOpen(false)}
                  >
                    Cancelar
                  </button>
                  <button
                    className="primary"
                    disabled={busy || (production && !productionConfirmed)}
                  >
                    {busy
                      ? "Emitiendo…"
                      : production
                        ? "Emitir factura real"
                        : "Enviar prueba al SRI"}
                  </button>
                </div>
              </>
            ) : (
              <div className="invoice-proof">
                <b>Factura procesada correctamente</b>
                <span>
                  <strong>Estado:</strong> {result.status}
                </span>
                <span>
                  <strong>Secuencial:</strong>{" "}
                  {String(result.sequence).padStart(9, "0")}
                </span>
                <span>
                  <strong>Clave de acceso:</strong>{" "}
                  <code>{result.accessKey}</code>
                </span>
                <span>
                  <strong>Total:</strong> $
                  {(result.totalCents / 100).toFixed(2)}
                </span>
                <a href="?view=invoices">Ver en comprobantes</a>
              </div>
            )}
          </form>
        </div>
      )}
    </span>
  );
}
function InvoicesPage({
  rows,
  reload,
}: {
  rows: any[];
  reload: () => Promise<void>;
}) {
  const [drivers, setDrivers] = useState<any[]>([]),
    [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [form, setForm] = useState({
      driverId: "",
      description: "Servicio de transporte",
      amount: "5.00",
      vatBps: 0,
    });
  useEffect(() => {
    call("/drivers")
      .then(setDrivers)
      .catch((e) => setMessage(e.message));
  }, []);
  const eligible = drivers.filter(
    (d) =>
      d.status === "ACTIVE" &&
      d.signatures?.some((s: any) => s.status === "VALID"),
  );
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (
      !confirm(
        "Se enviará una factura tributaria REAL al SRI en producción. ¿Continuar?",
      )
    )
      return;
    setBusy(true);
    setMessage("");
    try {
      await call("/invoices/manual", {
        method: "POST",
        headers: {
          "Idempotency-Key": idempotencyKey(),
          "X-Confirm-Production": "true",
        },
        body: JSON.stringify({
          driverId: form.driverId,
          description: form.description,
          subtotalCents: Math.round(Number(form.amount) * 100),
          vatBps: form.vatBps,
        }),
      });
      setOpen(false);
      await reload();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="actions">
        <p>Emisión manual inmediata en ambiente de pruebas.</p>
        <button
          className="primary"
          disabled={!eligible.length}
          onClick={() => setOpen(!open)}
        >
          {open ? "Cancelar" : "Emitir factura"}
        </button>
      </div>
      {message && <div className="error">{message}</div>}
      {!eligible.length && (
        <div className="notice">
          <b>Sin conductores habilitados</b>
          <span>
            Valida un conductor y carga una firma vigente antes de emitir.
          </span>
        </div>
      )}
      {open && (
        <form className="panel entity-form" onSubmit={submit}>
          <h2>Nueva factura manual</h2>
          <div className="form-grid">
            <label>
              Conductor
              <select
                required
                value={form.driverId}
                onChange={(e) => setForm({ ...form, driverId: e.target.value })}
              >
                <option value="">Seleccionar…</option>
                {eligible.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.legalName} — {d.cooperative?.legalName}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Importe sin IVA ($)
              <input
                required
                type="number"
                min="0.01"
                step="0.01"
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
              />
            </label>
            <label>
              IVA
              <select
                value={form.vatBps}
                onChange={(e) =>
                  setForm({ ...form, vatBps: Number(e.target.value) })
                }
              >
                <option value={0}>0%</option>
                <option value={1500}>15%</option>
              </select>
            </label>
            <label className="wide">
              Descripción
              <input
                required
                value={form.description}
                onChange={(e) =>
                  setForm({ ...form, description: e.target.value })
                }
              />
            </label>
          </div>
          <button className="primary" disabled={busy}>
            {busy ? "Procesando…" : "Confirmar y emitir"}
          </button>
        </form>
      )}
      <Table tab="invoices" rows={rows} onReload={reload} />
    </>
  );
}
function Table({
  tab,
  rows,
  onReload,
}: {
  tab: Tab;
  rows: unknown;
  onReload?: () => Promise<void>;
}) {
  const [page, setPage] = useState(1),
    [pageSize, setPageSize] = useState(10),
    [from, setFrom] = useState(""),
    [to, setTo] = useState("");
  if (!Array.isArray(rows))
    return (
      <div className="error">
        La respuesta de esta sección no tiene el formato esperado. Recarga la
        página.
      </div>
    );
  const filteredRows = rows.filter((row: any) => {
    const raw = row.createdAt || row.issuedAt;
    if (!raw) return true;
    const date = new Date(raw);
    return (
      (!from || date >= new Date(`${from}T00:00:00`)) &&
      (!to || date <= new Date(`${to}T23:59:59`))
    );
  });
  const pages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const current = Math.min(page, pages);
  const pageRows = filteredRows.slice(
    (current - 1) * pageSize,
    current * pageSize,
  );
  return (
    <section className="panel">
      <div className="tablehead">
        <h2>{filteredRows.length} registros</h2>
        <span>Actualizado ahora</span>
      </div>
      <div className="data-filters">
        <label>
          Desde
          <input
            type="date"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              setPage(1);
            }}
          />
        </label>
        <label>
          Hasta
          <input
            type="date"
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              setPage(1);
            }}
          />
        </label>
        <label>
          Por página
          <select
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
          >
            <option>10</option>
            <option>25</option>
            <option>50</option>
          </select>
        </label>
      </div>
      <table>
        <thead>
          <tr>
            {tab === "cooperatives" ? (
              <>
                <th>Razón social</th>
                <th>RUC</th>
                <th>Estado</th>
                <th>Conductores</th>
              </>
            ) : tab === "drivers" ? (
              <>
                <th>Conductor</th>
                <th>RUC</th>
                <th>Cooperativa</th>
                <th>Estado</th>
                <th>Firma</th>
              </>
            ) : tab === "invoices" ? (
              <>
                <th>Fecha</th>
                <th>Número</th>
                <th>Conductor</th>
                <th>Cooperativa</th>
                <th>Total</th>
                <th>Ambiente</th>
                <th>Estado</th>
                <th>Origen</th>
                <th>Documentos</th>
                <th>Acciones</th>
              </>
            ) : (
              <>
                <th>Fecha</th>
                <th>Tipo</th>
                <th>Mensaje</th>
                <th>Estado</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {pageRows.map((r: any) => (
            <tr key={r.id}>
              {tab === "cooperatives" ? (
                <>
                  <td>{r.legalName}</td>
                  <td>{r.ruc}</td>
                  <td>
                    <Badge s={r.status} />
                  </td>
                  <td>{r._count?.drivers}</td>
                </>
              ) : tab === "drivers" ? (
                <>
                  <td>{r.legalName}</td>
                  <td>{r.ruc}</td>
                  <td>{r.cooperative?.legalName}</td>
                  <td>
                    <Badge s={r.status} />
                  </td>
                  <td>
                    {r.signatures?.[0]
                      ? new Date(r.signatures[0].expiresAt).toLocaleDateString(
                          "es-EC",
                        )
                      : "Sin firma"}
                  </td>
                </>
              ) : tab === "invoices" ? (
                <>
                  <td>{new Date(r.createdAt).toLocaleString("es-EC")}</td>
                  <td>
                    {r.establishment}-{r.emissionPoint}-
                    {String(r.sequence).padStart(9, "0")}
                  </td>
                  <td>{r.driver?.legalName}</td>
                  <td>{r.cooperative?.legalName}</td>
                  <td>${(r.totalCents / 100).toFixed(2)}</td>
                  <td>
                    <span
                      className={`invoice-environment ${r.environment === "TESTING" ? "testing" : "production"}`}
                    >
                      {r.environment === "TESTING" ? "PRUEBAS" : "PRODUCCIÓN"}
                    </span>
                  </td>
                  <td>
                    <Badge s={r.status} />
                  </td>
                  <td>
                    <SourceBadge invoice={r} />
                  </td>
                  <td>
                    <ArtifactButtons invoice={r} />
                  </td>
                  <td>
                    <RetryInvoiceButton invoice={r} onReload={onReload} />
                  </td>
                </>
              ) : (
                <>
                  <td>{new Date(r.createdAt).toLocaleString("es-EC")}</td>
                  <td>{r.kind}</td>
                  <td>{r.message}</td>
                  <td>
                    <Badge s={r.status} />
                  </td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && (
        <div className="empty">No hay registros para mostrar.</div>
      )}
      <div className="pagination">
        <button disabled={current <= 1} onClick={() => setPage(current - 1)}>
          ← Anterior
        </button>
        <span>
          Página {current} de {pages}
        </span>
        <button
          disabled={current >= pages}
          onClick={() => setPage(current + 1)}
        >
          Siguiente →
        </button>
      </div>
    </section>
  );
}
function RetryInvoiceButton({
  invoice,
  onReload,
}: {
  invoice: any;
  onReload?: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canRetry =
    ["PENDING", "FAILED", "BLOCKED", "REJECTED"].includes(invoice.status) &&
    invoiceSource(invoice) === "SYSTEM";
  if (!canRetry) return <span>—</span>;
  async function retry() {
    const production = invoice.environment === "PRODUCTION";
    const entered = prompt(
      "Secuencial de la factura (1 a 9 dígitos):",
      String(invoice.sequence),
    );
    if (entered === null) return;
    const normalized = entered.trim();
    if (!/^\d{1,9}$/.test(normalized) || Number(normalized) < 1) {
      setError("Ingresa un secuencial válido entre 1 y 999999999");
      return;
    }
    const sequence = Number(normalized);
    const fullNumber = `${invoice.establishment}-${invoice.emissionPoint}-${String(sequence).padStart(9, "0")}`;
    if (
      !confirm(
        production
          ? `Se reintentará la factura REAL ${fullNumber} en el SRI. ¿Continuar?`
          : `¿Reintentar la factura ${fullNumber}?`,
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      await call(`/invoices/${invoice.id}/retry`, {
        method: "POST",
        headers: production ? { "X-Confirm-Production": "true" } : {},
        body: JSON.stringify({ sequence }),
      });
      if (onReload) await onReload();
      else location.reload();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="retry-action">
      <button className="retry-button" disabled={busy} onClick={retry}>
        {busy ? "Reintentando…" : "✎ Editar y reintentar"}
      </button>
      {error && <small>{error}</small>}
    </div>
  );
}
function ArtifactButtons({ invoice }: { invoice: any }) {
  const [error, setError] = useState("");
  const kinds = new Set(
    (invoice.artifacts ?? []).map((item: any) => item.kind),
  );
  async function download(kind: "AUTHORIZED_XML" | "RIDE_PDF") {
    setError("");
    try {
      await downloadArtifact(invoice.id, kind);
    } catch (caught) {
      setError((caught as Error).message);
    }
  }
  const source = invoiceSource(invoice);
  async function downloadImported() {
    setError("");
    try {
      const token = localStorage.getItem("token");
      const response = await fetch(
        `${API}/invoices/${invoice.id}/imported-pdf`,
        { headers: token ? { Authorization: `Bearer ${token}` } : {} },
      );
      if (!response.ok)
        throw new Error(
          (await response.json()).message || "No se pudo generar el PDF",
        );
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `registro-importado-${invoice.sequence}.pdf`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (caught) {
      setError((caught as Error).message);
    }
  }
  return (
    <div className="document-actions">
      {kinds.has("AUTHORIZED_XML") && (
        <button onClick={() => download("AUTHORIZED_XML")}>XML</button>
      )}
      {kinds.has("RIDE_PDF") && (
        <button onClick={() => download("RIDE_PDF")}>PDF RIDE</button>
      )}
      {source !== "SYSTEM" && (
        <button
          className="imported-pdf"
          title="PDF informativo; no es un RIDE autorizado"
          onClick={downloadImported}
        >
          PDF importado
        </button>
      )}
      {!kinds.size && source === "SYSTEM" && <span>—</span>}
      {error && <small>{error}</small>}
    </div>
  );
}
function invoiceSource(invoice: any): "SYSTEM" | "SRI_IMPORT" | "MANUAL" {
  const imported = invoice.sriResponse?.importedFrom;
  return imported === "MANUAL_EXCEL"
    ? "MANUAL"
    : imported
      ? "SRI_IMPORT"
      : "SYSTEM";
}
function SourceBadge({ invoice }: { invoice: any }) {
  const source = invoiceSource(invoice);
  return (
    <span className={`source-badge ${source.toLowerCase()}`}>
      {source === "MANUAL"
        ? "CARGA MANUAL"
        : source === "SRI_IMPORT"
          ? "IMPORTADO SRI"
          : "EMITIDO AQUÍ"}
    </span>
  );
}
function ReportsPage({ rows }: { rows: any[] }) {
  const [status, setStatus] = useState("ALL");
  const filtered =
    status === "ALL"
      ? rows
      : rows.filter((invoice) => invoice.status === status);
  const options = [
    ["ALL", "Todos"],
    ["AUTHORIZED", "Autorizadas"],
    ["PENDING", "Pendientes"],
    ["FAILED", "Fallidas"],
    ["REJECTED", "Rechazadas"],
  ];
  return (
    <>
      <div className="actions">
        <p>
          Historial documental, diferenciando emisiones propias e importaciones.
        </p>
      </div>
      <div className="report-status-cards">
        {options.map(([value, label]) => {
          const count =
            value === "ALL"
              ? rows.length
              : rows.filter((invoice) => invoice.status === value).length;
          return (
            <button
              key={value}
              className={status === value ? "active" : ""}
              onClick={() => setStatus(value)}
            >
              <span>{label}</span>
              <b>{count}</b>
              <small>Ver comprobantes</small>
            </button>
          );
        })}
      </div>
      <Table tab="invoices" rows={filtered} />
    </>
  );
}
function Badge({ s }: { s: string }) {
  return (
    <span
      className={
        "badge " +
        (s === "ACTIVE" || s === "AUTHORIZED" || s === "CLOSED"
          ? "ok"
          : s === "PENDING" || s === "OPEN"
            ? "warn"
            : "muted")
      }
    >
      {s}
    </span>
  );
}
createRoot(document.getElementById("root")!).render(
  localStorage.getItem("token") ? <App /> : <Login />,
);
