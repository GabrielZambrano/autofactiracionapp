# Auto Facturación

MVP interno para administrar cooperativas, conductores y facturación electrónica. La integración incluida es **exclusivamente simulada**; el arranque en producción se bloquea mientras no exista un proveedor SRI real.

## Inicio local

1. Copiar `.env.example` a `.env` y reemplazar todos los secretos.
2. Ejecutar `docker compose up --build -d`.
3. El contenedor crea el esquema y el administrador configurado en `.env` de forma idempotente.
4. Abrir `http://localhost:8080`. Mailpit está en `http://127.0.0.1:8025`.

Para desarrollo sin contenedores: `npm install`, `npm run db:generate`, `npm run dev`.

## Salvaguardas

- `NODE_ENV=production` rechaza `SRI_PROVIDER=mock` y `ALLOW_MOCK_INVOICING=true`.
- Una validación tributaria simulada nunca habilita emisiones en ambiente SRI de producción.
- Firmas y contraseñas se cifran con AES-256-GCM; configure `MASTER_ENCRYPTION_KEY` fuera del repositorio.
- Añada el módulo Node existente bajo `reference/` antes de construir el adaptador real y sus pruebas de caracterización.

Consulte [docs/OPERATIONS.md](docs/OPERATIONS.md) para despliegue, respaldo y recuperación.
