import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  PORT: z.coerce.number().default(3000),
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
  JWT_SECRET: z.string().min(32),
  MASTER_ENCRYPTION_KEY: z.string().min(20),
  SRI_PROVIDER: z.enum(['mock', 'real']).default('mock'),
  SRI_ENVIRONMENT: z.enum(['testing', 'production']).default('testing'),
  ALLOW_SRI_PRODUCTION: z.coerce.boolean().default(false),
  SOFTWARE_PROVIDER_RUC: z.preprocess((value) => value === '' ? undefined : value, z.string().regex(/^\d{13}$/).optional()),
  TAXPAYER_API_URL: z.string().url().default('http://127.0.0.1:3000'),
  TAXPAYER_API_KEY: z.preprocess((value) => value === '' ? undefined : value, z.string().min(20).optional()),
  TAXPAYER_API_PATH: z.string().default('/api/consultar-cliente'),
  TAXPAYER_API_ENV_FILE: z.string().default('/root/sri-consulta-api/.env'),
  ALLOW_MOCK_INVOICING: z.coerce.boolean().default(false),
  STORAGE_PATH: z.string().default('./storage'),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().default(1025),
  SMTP_SECURE: z.preprocess((value) => value === 'true' || value === true, z.boolean()).default(false),
  SMTP_USER: z.preprocess((value) => value === '' ? undefined : value, z.string().email().optional()),
  SMTP_PASS: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
  SMTP_FROM: z.string().default('facturacion@example.local'),
  NOTIFICATION_EMAILS: z.string().default('')
  ,MOBILE_APP_DOWNLOAD_URL: z.string().url().default('https://autofact.taxiadmin.cloud')
  ,SRI_DOWNLOADER_URL: z.string().url().default('http://127.0.0.1:3210')
  ,SRI_DOWNLOADER_ADMIN_TOKEN: z.string().min(24).optional()
  ,SRI_DOWNLOADER_ADMIN_TOKEN_FILE: z.string().default('/opt/sri-downloader/secrets/panel_admin_token.txt')
  ,SRI_DOWNLOADER_SYNC_INTERVAL_MS: z.coerce.number().int().min(15000).default(60000)
  ,ENABLE_VAT_REFUND_ADULTS: z.preprocess((value) => value === 'true' || value === '1' || value === true, z.boolean()).default(false)
});

export const config = schema.parse(process.env);

if (config.NODE_ENV === 'production' && (config.SRI_PROVIDER === 'mock' || config.ALLOW_MOCK_INVOICING)) {
  throw new Error('Configuración insegura: el proveedor SRI simulado no puede usarse en producción');
}
if (config.SRI_ENVIRONMENT === 'production' && (config.SRI_PROVIDER !== 'real' || !config.ALLOW_SRI_PRODUCTION)) {
  throw new Error('Producción SRI bloqueada: requiere proveedor real y confirmación ALLOW_SRI_PRODUCTION');
}
