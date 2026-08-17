import ExcelJS from 'exceljs';

type FinancialRow = {
  date: Date;
  name: string;
  identification: string;
  documentNumber: string;
  accessKey?: string | null;
  description?: string | null;
  subtotalCents: number;
  vatCents: number;
  totalCents: number;
  status?: string | null;
};

type AccountRow = {
  issuedAt: Date;
  dueAt?: Date | null;
  counterpartyName: string;
  counterpartyIdentification?: string | null;
  documentNumber: string;
  totalCents: number;
  paidCents: number;
  status: string;
  paymentMethod?: string | null;
};

type TreasuryRow = {
  movementAt: Date;
  accountType: string;
  direction: string;
  paymentMethod: string;
  description: string;
  reference?: string | null;
  amountCents: number;
  syncState: string;
};

const moneyColumns = ['subtotal', 'vat', 'total'];

function configureDocumentSheet(sheet: ExcelJS.Worksheet, rows: FinancialRow[], counterpartyLabel: string) {
  sheet.columns = [
    { header: 'FECHA', key: 'date', width: 15 },
    { header: counterpartyLabel, key: 'name', width: 38 },
    { header: 'RUC / CÉDULA', key: 'identification', width: 20 },
    { header: 'COMPROBANTE', key: 'documentNumber', width: 24 },
    { header: 'CLAVE DE ACCESO', key: 'accessKey', width: 52 },
    { header: 'DESCRIPCIÓN', key: 'description', width: 45 },
    { header: 'SUBTOTAL', key: 'subtotal', width: 14 },
    { header: 'IVA', key: 'vat', width: 12 },
    { header: 'TOTAL', key: 'total', width: 14 },
    { header: 'ESTADO', key: 'status', width: 18 },
  ];
  for (const row of rows) {
    sheet.addRow({
      date: row.date,
      name: row.name,
      identification: row.identification,
      documentNumber: row.documentNumber,
      accessKey: row.accessKey || '',
      description: row.description || '',
      subtotal: row.subtotalCents / 100,
      vat: row.vatCents / 100,
      total: row.totalCents / 100,
      status: row.status || '',
    });
  }
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = { from: 'A1', to: 'J1' };
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF17324F' } };
  sheet.getColumn('date').numFmt = 'dd/mm/yyyy';
  for (const key of moneyColumns) sheet.getColumn(key).numFmt = '$#,##0.00';
}

function configureAccountSheet(sheet: ExcelJS.Worksheet, rows: AccountRow[], counterpartyLabel: string) {
  sheet.columns = [
    { header: 'EMISIÓN', key: 'issuedAt', width: 15 }, { header: 'VENCIMIENTO', key: 'dueAt', width: 15 },
    { header: counterpartyLabel, key: 'name', width: 38 }, { header: 'RUC / CÉDULA', key: 'identification', width: 20 },
    { header: 'DOCUMENTO', key: 'document', width: 24 }, { header: 'TOTAL', key: 'total', width: 14 },
    { header: 'ABONADO', key: 'paid', width: 14 }, { header: 'SALDO', key: 'outstanding', width: 14 },
    { header: 'ESTADO', key: 'status', width: 18 }, { header: 'MÉTODO', key: 'method', width: 22 },
  ];
  for (const row of rows) sheet.addRow({ issuedAt: row.issuedAt, dueAt: row.dueAt || '', name: row.counterpartyName, identification: row.counterpartyIdentification || '', document: row.documentNumber, total: row.totalCents / 100, paid: row.paidCents / 100, outstanding: Math.max(0, row.totalCents - row.paidCents) / 100, status: row.status, method: row.paymentMethod || '' });
  sheet.views = [{ state: 'frozen', ySplit: 1 }]; sheet.autoFilter = { from: 'A1', to: 'J1' };
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }; sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF17324F' } };
  sheet.getColumn('issuedAt').numFmt = 'dd/mm/yyyy'; sheet.getColumn('dueAt').numFmt = 'dd/mm/yyyy';
  for (const key of ['total', 'paid', 'outstanding']) sheet.getColumn(key).numFmt = '$#,##0.00';
}

function configureTreasurySheet(sheet: ExcelJS.Worksheet, rows: TreasuryRow[]) {
  sheet.columns = [
    { header: 'FECHA', key: 'date', width: 15 }, { header: 'CUENTA', key: 'account', width: 14 },
    { header: 'TIPO', key: 'direction', width: 14 }, { header: 'MÉTODO', key: 'method', width: 22 },
    { header: 'DESCRIPCIÓN', key: 'description', width: 45 }, { header: 'REFERENCIA', key: 'reference', width: 24 },
    { header: 'ENTRADA', key: 'inflow', width: 14 }, { header: 'SALIDA', key: 'outflow', width: 14 },
    { header: 'SINCRONIZACIÓN', key: 'syncState', width: 18 },
  ];
  for (const row of rows) sheet.addRow({ date: row.movementAt, account: row.accountType, direction: row.direction, method: row.paymentMethod, description: row.description, reference: row.reference || '', inflow: row.direction === 'INFLOW' ? row.amountCents / 100 : 0, outflow: row.direction === 'OUTFLOW' ? row.amountCents / 100 : 0, syncState: row.syncState });
  sheet.views = [{ state: 'frozen', ySplit: 1 }]; sheet.autoFilter = { from: 'A1', to: 'I1' };
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }; sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF17324F' } };
  sheet.getColumn('date').numFmt = 'dd/mm/yyyy'; sheet.getColumn('inflow').numFmt = '$#,##0.00'; sheet.getColumn('outflow').numFmt = '$#,##0.00';
}

export async function generateFinancialExcel(input: {
  entityName: string;
  identification: string;
  year: number;
  month?: number;
  sales: FinancialRow[];
  purchases: FinancialRow[];
  receivables?: AccountRow[];
  payables?: AccountRow[];
  treasury?: TreasuryRow[];
}) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'AutoFact';
  workbook.created = new Date();

  configureDocumentSheet(workbook.addWorksheet('Ventas'), input.sales, 'CLIENTE');
  configureDocumentSheet(workbook.addWorksheet('Compras'), input.purchases, 'PROVEEDOR');
  if (input.receivables) configureAccountSheet(workbook.addWorksheet('Cuentas por cobrar'), input.receivables, 'CLIENTE');
  if (input.payables) configureAccountSheet(workbook.addWorksheet('Cuentas por pagar'), input.payables, 'PROVEEDOR');
  if (input.treasury) configureTreasurySheet(workbook.addWorksheet('Caja y bancos'), input.treasury);

  const salesSubtotal = input.sales.reduce((sum, row) => sum + row.subtotalCents, 0) / 100;
  const salesVat = input.sales.reduce((sum, row) => sum + row.vatCents, 0) / 100;
  const salesTotal = input.sales.reduce((sum, row) => sum + row.totalCents, 0) / 100;
  const purchaseSubtotal = input.purchases.reduce((sum, row) => sum + row.subtotalCents, 0) / 100;
  const purchaseVat = input.purchases.reduce((sum, row) => sum + row.vatCents, 0) / 100;
  const purchaseTotal = input.purchases.reduce((sum, row) => sum + row.totalCents, 0) / 100;
  const summary = workbook.addWorksheet('Consolidado');
  summary.columns = [
    { key: 'label', width: 30 },
    { key: 'sales', width: 18 },
    { key: 'purchases', width: 18 },
    { key: 'difference', width: 18 },
  ];
  summary.addRow(['EMPRESA / SOCIO', input.entityName]);
  summary.addRow(['RUC / CÉDULA', input.identification]);
  summary.addRow(['PERÍODO', input.month ? `${String(input.month).padStart(2, '0')}/${input.year}` : String(input.year)]);
  summary.addRow([]);
  summary.addRow(['CONCEPTO', 'VENTAS', 'COMPRAS', 'DIFERENCIA']);
  summary.addRow(['Cantidad de comprobantes', input.sales.length, input.purchases.length, input.sales.length - input.purchases.length]);
  summary.addRow(['Subtotal', salesSubtotal, purchaseSubtotal, salesSubtotal - purchaseSubtotal]);
  summary.addRow(['IVA', salesVat, purchaseVat, salesVat - purchaseVat]);
  summary.addRow(['Total', salesTotal, purchaseTotal, salesTotal - purchaseTotal]);
  summary.getRow(5).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  summary.getRow(5).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF17324F' } };
  for (const rowNumber of [7, 8, 9]) {
    for (const columnNumber of [2, 3, 4]) summary.getCell(rowNumber, columnNumber).numFmt = '$#,##0.00';
  }
  summary.getColumn(1).font = { bold: true };

  if (input.receivables || input.payables || input.treasury) {
    const receivableBalance = (input.receivables || []).reduce((sum, row) => sum + Math.max(0, row.totalCents - row.paidCents), 0) / 100;
    const payableBalance = (input.payables || []).reduce((sum, row) => sum + Math.max(0, row.totalCents - row.paidCents), 0) / 100;
    const inflows = (input.treasury || []).filter((row) => row.direction === 'INFLOW').reduce((sum, row) => sum + row.amountCents, 0) / 100;
    const outflows = (input.treasury || []).filter((row) => row.direction === 'OUTFLOW').reduce((sum, row) => sum + row.amountCents, 0) / 100;
    summary.addRow([]);
    const financeHeader = summary.addRow(['CONTROL FINANCIERO', 'VALOR']);
    financeHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } }; financeHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF17324F' } };
    for (const [label, value] of [['Cuentas por cobrar', receivableBalance], ['Cuentas por pagar', payableBalance], ['Entradas de caja/banco', inflows], ['Salidas de caja/banco', outflows], ['Flujo neto', inflows - outflows]] as const) {
      const row = summary.addRow([label, value]); row.getCell(2).numFmt = '$#,##0.00';
    }
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
