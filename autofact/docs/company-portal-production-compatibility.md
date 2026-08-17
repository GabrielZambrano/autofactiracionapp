# Compatibilidad del portal empresarial con producción

Referencia verificada antes de modificar: el build local de `apps/company-portal` y los archivos críticos de API coincidieron por SHA-256 con la versión publicada.

## Funciones que deben conservarse

- Acceso empresarial y aislamiento por empresa.
- Resumen, ventas, compras, socios, clientes, productos y configuración.
- Emisión manual registrada inmediatamente en AutoFact, sin cambiar firma, SRI ni motor de autorización.
- Notificaciones por correo y configuración de correo empresarial.
- Mejoras visuales y comportamiento adaptable del portal.
- Exportación/descarga Excel existente en AutoFact.
- Descarga y visualización de PDF/XML disponibles.

## Extensión incremental añadida

- Proveedores con identificación compartida, origen y estado de sincronización.
- Consulta de cédula/RUC mediante el `taxpayerProvider` interno existente.
- Compras/gastos con factura, otro comprobante válido o sin comprobante.
- Motivo y responsable obligatorios cuando no existe factura.
- Evidencia opcional controlada (PDF/JPG/PNG, máximo 5 MB).
- Cola idempotente, reintentos, estados y auditoría por empresa.

## Regresión mínima antes de publicar en el futuro

1. Ingreso y sesión empresarial.
2. Dashboard y filtros.
3. Listados y descarga de ventas/compras.
4. Alta/edición de clientes, productos y proveedores.
5. Consulta tributaria por identificación.
6. Registro de cada clasificación de gasto y reintento de sincronización.
7. Envío de correos configurados.
8. Exportación Excel.
9. Emisión manual en el entorno autorizado, mediante el flujo AutoFact existente.
10. Aislamiento: ninguna empresa puede leer o modificar registros de otra.
