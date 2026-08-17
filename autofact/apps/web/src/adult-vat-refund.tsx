import React, { useEffect, useMemo, useState } from "react";
import { verifyAndSaveSriCredentials } from "./sri-credential-verification";
import "./adult-vat-refund.css";

const API = "/api/v1";
async function request(path: string, options: RequestInit = {}) {
  const token = localStorage.getItem("token");
  const response = await fetch(API + path, {
    ...options,
    headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers },
  });
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(data?.message || "No se pudo completar la operación");
  return data;
}
async function download(path: string, filename: string) {
  const token = localStorage.getItem("token");
  const response = await fetch(API + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!response.ok) throw new Error("No se pudo descargar el comprobante");
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a"); anchor.href = url; anchor.download = filename; anchor.click(); URL.revokeObjectURL(url);
}

const statusLabels: Record<string, string> = { PENDIENTE: "Pendiente", PROCESANDO: "Procesando", COMPLETADO: "Completado", SIN_DOCUMENTOS: "Sin documentos", SESION_EXPIRADA: "Sesión expirada", ERROR_SRI: "Error SRI", ERROR_API: "Error API", ERROR_DESCARGA: "Error de descarga" };
const failed = (status: string) => /ERROR|EXPIRADA|INTERVENCION/.test(status || "");
const money = (value: number) => `$${((value || 0) / 100).toFixed(2)}`;

export function AdultVatRefundPage({ profiles, reload }: { profiles: any[]; reload: () => Promise<void> }) {
  const [selectedId, setSelectedId] = useState(profiles[0]?.id || "");
  const [detail, setDetail] = useState<any>(null);
  const [tax, setTax] = useState<any>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [create, setCreate] = useState({ identification: "", legalName: "", email: "", address: "" });
  const [credentials, setCredentials] = useState({ username: "", password: "" });
  const [credentialProgress, setCredentialProgress] = useState("");
  const [showCredentialForm, setShowCredentialForm] = useState(false);
  const [openPanel, setOpenPanel] = useState<"access" | "download" | "schedule" | null>(null);
  const [job, setJob] = useState({ documentDirection: "RECEIVED", periodMode: "MONTH", referenceDate: new Date().toISOString().slice(0, 10) });
  const [schedule, setSchedule] = useState({ documentDirection: "RECEIVED", cadence: "DAILY", periodMode: "DAY", localTime: "02:00", timezone: "America/Guayaquil", weekday: null, monthDay: null });
  const selected = profiles.find((row) => row.id === selectedId) || profiles[0];

  async function loadSelected(id = selected?.id) {
    if (!id) { setDetail(null); setTax(null); return; }
    const [sri, control] = await Promise.all([request(`/cooperatives/${id}/sri-downloads`), request(`/cooperatives/${id}/tax-control`)]);
    setDetail(sri); setTax(control);
    setCredentials((value) => ({ ...value, username: sri.sriCompany?.username || sri.cooperative.ruc.slice(0, 10) }));
    return sri;
  }
  useEffect(() => { void loadSelected(selectedId || profiles[0]?.id); }, [selectedId, profiles.length]);

  async function run(action: () => Promise<any>, success: string) {
    setBusy(true); setMessage("");
    try { await action(); setMessage(success); await reload(); await loadSelected(); return true; }
    catch (error) { setMessage((error as Error).message); return false; }
    finally { setBusy(false); setCredentialProgress(""); }
  }
  const expenses = tax?.expenses || [];
  const totals = useMemo(() => expenses.reduce((acc: any, row: any) => ({ subtotal: acc.subtotal + row.subtotalCents, vat: acc.vat + row.vatCents, total: acc.total + row.totalCents }), { subtotal: 0, vat: 0, total: 0 }), [expenses]);
  const jobs = detail?.jobs || [];
  const schedules = detail?.schedules || [];
  const activeJob = jobs.find((row: any) => row.status === "PENDIENTE" || row.status === "PROCESANDO");
  const latestJob = activeJob || jobs[0];
  const progress = latestJob?.found_count > 0
    ? Math.min(100, Math.round(((latestJob.downloaded_count || 0) / latestJob.found_count) * 100))
    : latestJob?.status === "PROCESANDO" ? 35 : latestJob?.status === "PENDIENTE" ? 8 : 100;

  useEffect(() => {
    if (!selected?.id || !activeJob?.id) return;
    let stopped = false;
    const timer = window.setInterval(async () => {
      try {
        const refreshed = await loadSelected(selected.id);
        const stillActive = refreshed?.jobs?.some((row: any) => row.status === "PENDIENTE" || row.status === "PROCESANDO");
        if (!stillActive && !stopped) await reload();
      } catch { /* La tabla conserva el último estado y vuelve a intentar. */ }
    }, 5000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [selected?.id, activeJob?.id]);
  useEffect(() => { if (activeJob?.id) setOpenPanel("download"); }, [activeJob?.id]);
  const togglePanel = (panel: "access" | "download" | "schedule") => setOpenPanel((current) => current === panel ? null : panel);

  return <div className="adult-refund-page">
    <section className="adult-refund-hero">
      <div><small>CATEGORÍA C · AD</small><h2>Devolución de IVA · Adulto mayor</h2><p>Perfiles individuales para validar el acceso al SRI y descargar únicamente facturas recibidas.</p></div>
      <button className="primary" onClick={() => setShowCreate(true)}>+ Registrar adulto mayor</button>
    </section>
    <section className="adult-profile-strip">
      {profiles.length ? profiles.map((row) => <button key={row.id} className={selected?.id === row.id ? "active" : ""} onClick={() => setSelectedId(row.id)}><span>{row.status === "ACTIVE" ? "Acceso SRI validado" : "Login pendiente"}</span><b>{row.legalName}</b><small>C.I. {row.ruc.slice(0, 10)} · {row._count?.expenses || 0} facturas</small></button>) : <div className="empty-state">Todavía no existen beneficiarios registrados.</div>}
    </section>
    {message && <div className={/guardad|encolad|validado|programación|eliminad/i.test(message) ? "notice" : "error"}>{message}</div>}
    {selected && <>
      <section className="panel adult-profile-head">
        <div><small>PERSONA INDIVIDUAL</small><h2>{selected.legalName}</h2><p>C.I. {selected.ruc.slice(0, 10)} · Acceso personal al SRI</p><div className="sri-tags"><span className={detail?.sriCompany ? "ok" : "warn"}>{detail?.sriCompany ? "Login SRI validado · Credencial cifrada" : "Ingresa cédula y clave para validar"}</span><span>{schedules.length} programación(es)</span><span>{expenses.length} comprobantes recibidos</span></div></div>
      </section>
      <section className="adult-refund-grid">
        <form className={`panel compact-control-card sri-connection-card ${detail?.sriCompany ? "connected" : ""}`} onSubmit={async (event) => { event.preventDefault(); const saved = await run(() => verifyAndSaveSriCredentials(request, `/cooperatives/${selected.id}/sri-downloads`, credentials, setCredentialProgress), "Acceso SRI verificado y guardado de forma cifrada."); if (saved) { setShowCredentialForm(false); setOpenPanel(null); setCredentials((value) => ({ ...value, password: "" })); } }}>
          <button type="button" className="accordion-trigger" aria-expanded={openPanel === "access"} onClick={() => togglePanel("access")}><span><small>ACCESO AL SRI</small><strong>{detail?.sriCompany ? "Conectado al SRI" : "Conectar credenciales"}</strong></span><em className={detail?.sriCompany ? "ok" : "pending"}>{detail?.sriCompany ? "Validado" : "Pendiente"}</em><i>{openPanel === "access" ? "⌃" : "⌄"}</i></button>
          {openPanel === "access" && <div className="accordion-content">{detail?.sriCompany && !showCredentialForm ? <div className="sri-connected-state"><div className="connection-check">✓</div><div><h3>Credencial protegida</h3><p>Usuario {selected.ruc.slice(0, 10)} · cifrado activo.</p></div><button type="button" className="secondary" onClick={() => setShowCredentialForm(true)}>Actualizar contraseña</button></div> : <><label>Cédula (usuario SRI)<input required readOnly inputMode="numeric" value={selected.ruc.slice(0, 10)} /></label><label>Contraseña SRI<input required minLength={8} type="password" autoComplete="new-password" value={credentials.password} onChange={(event) => setCredentials({ ...credentials, username: selected.ruc.slice(0, 10), password: event.target.value })} /></label>{credentialProgress && <div className="notice">{credentialProgress}</div>}<div className="row-actions"><button className="primary" disabled={busy || credentials.password.length < 8}>{busy ? "Verificando…" : "Validar acceso y cifrar"}</button>{detail?.sriCompany && <button type="button" className="secondary" onClick={() => { setShowCredentialForm(false); setCredentials((value) => ({ ...value, password: "" })); }}>Cancelar</button>}</div></>}</div>}
        </form>
        <form className="panel compact-control-card download-process-card" onSubmit={(event) => { event.preventDefault(); setOpenPanel("download"); void run(() => request(`/cooperatives/${selected.id}/sri-downloads/jobs`, { method: "POST", body: JSON.stringify(job) }), "Descarga de facturas recibidas encolada."); }}>
          <button type="button" className="accordion-trigger" aria-expanded={openPanel === "download"} onClick={() => togglePanel("download")}><span><small>DESCARGA MANUAL</small><strong>Facturas recibidas</strong></span><em className={activeJob ? "working" : latestJob?.status === "COMPLETADO" ? "ok" : "neutral"}>{activeJob ? statusLabels[activeJob.status] : latestJob ? `${latestJob.downloaded_count || 0} descargadas` : "Configurar"}</em><i>{openPanel === "download" ? "⌃" : "⌄"}</i></button>
          {openPanel === "download" && <div className="accordion-content"><label>Período<select disabled={Boolean(activeJob)} value={job.periodMode} onChange={(event) => setJob({ ...job, periodMode: event.target.value })}><option value="DAY">Un día</option><option value="WEEK">Una semana</option><option value="MONTH">Mes completo</option><option value="YEAR">Año completo</option></select></label><label>Fecha de referencia<input required disabled={Boolean(activeJob)} type="date" value={job.referenceDate} onChange={(event) => setJob({ ...job, referenceDate: event.target.value })} /></label><button className="primary" disabled={busy || !detail?.sriCompany || Boolean(activeJob)}>{activeJob ? "Descarga en proceso…" : "Iniciar descarga"}</button>{latestJob && <div className={`download-live-status ${failed(latestJob.status) ? "failed" : latestJob.status === "COMPLETADO" ? "done" : "running"}`}><div className="download-status-heading"><span className="download-pulse" /><div><b>{statusLabels[latestJob.status] || latestJob.status}</b><small>{String(latestJob.period_start).slice(0, 10)} — {String(latestJob.period_end).slice(0, 10)}</small></div><strong>{activeJob ? `${progress}%` : `${latestJob.downloaded_count || 0}/${latestJob.found_count || 0}`}</strong></div><div className="download-progress"><i style={{ width: `${progress}%` }} /></div><div className="download-counts"><span>Encontrados <b>{latestJob.found_count || 0}</b></span><span>Descargados <b>{latestJob.downloaded_count || 0}</b></span></div>{latestJob.error_detail && <p>{latestJob.error_detail}</p>}<button type="button" className="secondary compact" onClick={() => void loadSelected(selected.id)}>Actualizar estado</button></div>}</div>}
        </form>
        <form className="panel compact-control-card" onSubmit={(event) => { event.preventDefault(); void run(() => request(`/cooperatives/${selected.id}/sri-downloads/schedules`, { method: "POST", body: JSON.stringify(schedule) }), "Programación diaria de recibidos guardada."); }}>
          <button type="button" className="accordion-trigger" aria-expanded={openPanel === "schedule"} onClick={() => togglePanel("schedule")}><span><small>AUTOMATIZACIÓN</small><strong>Programar descarga</strong></span><em className={schedules.length ? "ok" : "neutral"}>{schedules.length ? `${schedules.length} activa(s)` : "Opcional"}</em><i>{openPanel === "schedule" ? "⌃" : "⌄"}</i></button>
          {openPanel === "schedule" && <div className="accordion-content"><label>Frecuencia<select value={schedule.cadence} onChange={(event) => setSchedule({ ...schedule, cadence: event.target.value })}><option value="DAILY">Diaria</option><option value="WEEKLY">Semanal</option><option value="MONTHLY">Mensual</option></select></label><label>Hora<input required type="time" value={schedule.localTime} onChange={(event) => setSchedule({ ...schedule, localTime: event.target.value })} /></label><button className="primary" disabled={busy || !detail?.sriCompany}>Guardar programación</button></div>}
        </form>
      </section>
      <section className="adult-totals"><article><span>Facturas recibidas</span><b>{expenses.length}</b></article><article><span>Subtotal</span><b>{money(totals.subtotal)}</b></article><article><span>IVA registrado</span><b>{money(totals.vat)}</b></article><article><span>Total compras</span><b>{money(totals.total)}</b></article></section>
      <section className="panel"><div className="tablehead"><div><small>COMPROBANTES PARA DEVOLUCIÓN</small><h2>Facturas recibidas</h2></div><span>{expenses.length} registros</span></div><div className="table-scroll adult-expenses"><table><thead><tr><th>Fecha</th><th>Proveedor</th><th>RUC</th><th>Factura</th><th>IVA</th><th>Total</th><th>Archivos</th></tr></thead><tbody>{expenses.map((row: any) => <tr key={row.id}><td>{new Date(row.issuedAt).toLocaleDateString("es-EC")}</td><td><b>{row.issuerName}</b></td><td>{row.issuerRuc}</td><td>{row.documentNumber}</td><td>{money(row.vatCents)}</td><td><b>{money(row.totalCents)}</b></td><td><div className="row-actions"><button onClick={() => download(`/cooperatives/${selected.id}/expenses/${row.id}/pdf`, `factura-${row.documentNumber}.pdf`)}>PDF</button><button className="secondary" onClick={() => download(`/cooperatives/${selected.id}/expenses/${row.id}/xml`, `${row.documentNumber}.xml`)}>XML</button></div></td></tr>)}{!expenses.length && <tr><td colSpan={7}>No hay facturas descargadas todavía.</td></tr>}</tbody></table></div></section>
      <section className="panel"><div className="tablehead"><h2>Últimas ejecuciones</h2></div><div className="table-scroll"><table><thead><tr><th>Período</th><th>Estado</th><th>Descargados</th><th /></tr></thead><tbody>{jobs.slice(0, 20).map((row: any) => <tr key={row.id}><td>{row.period_mode}<small>{String(row.period_start).slice(0,10)} — {String(row.period_end).slice(0,10)}</small></td><td><span className={`sri-status ${failed(row.status) ? "bad" : row.status === "COMPLETADO" ? "good" : "pending"}`}>{statusLabels[row.status] || row.status}</span>{row.error_detail && <small className="job-reason">{row.error_detail}</small>}</td><td>{row.downloaded_count || 0} / {row.found_count || 0}</td><td>{failed(row.status) && <div className="row-actions"><button onClick={() => run(() => request(`/sri-downloads/jobs/${row.id}/retry`, { method: "POST", body: "{}" }), "Ejecución reenviada.")}>Reintentar</button><button className="secondary" onClick={() => window.confirm("¿Eliminar esta ejecución fallida?") && run(() => request(`/sri-downloads/jobs/${row.id}`, { method: "DELETE" }), "Ejecución eliminada.")}>Eliminar</button></div>}</td></tr>)}{!jobs.length && <tr><td colSpan={4}>Sin ejecuciones.</td></tr>}</tbody></table></div></section>
    </>}
    {showCreate && <div className="modalback"><form className="modal sri-modal" onSubmit={async (event) => { event.preventDefault(); if (await run(() => request("/vat-refund-adults", { method: "POST", body: JSON.stringify(create) }), "Adulto mayor registrado.")) { setShowCreate(false); setCreate({ identification: "", legalName: "", email: "", address: "" }); } }}><button type="button" className="modalclose" onClick={() => setShowCreate(false)}>×</button><small>CATEGORÍA C · AD</small><h2>Registrar beneficiario</h2><p>Puede ingresar cédula de 10 dígitos o RUC de 13 dígitos. El perfil no tendrá funciones de emisión.</p><label>Cédula o RUC<input required pattern="[0-9]{10}([0-9]{3})?" value={create.identification} onChange={(event) => setCreate({ ...create, identification: event.target.value })} /></label><label>Nombre completo<input required value={create.legalName} onChange={(event) => setCreate({ ...create, legalName: event.target.value })} /></label><label>Correo<input required type="email" value={create.email} onChange={(event) => setCreate({ ...create, email: event.target.value })} /></label><label>Dirección<input value={create.address} onChange={(event) => setCreate({ ...create, address: event.target.value })} /></label><div className="modalactions"><button type="button" className="secondary" onClick={() => setShowCreate(false)}>Cancelar</button><button className="primary" disabled={busy}>Registrar</button></div></form></div>}
  </div>;
}
