type Requester = (path: string, options?: RequestInit) => Promise<any>;

type CredentialCheck = {
  id: string;
  status: 'PENDING' | 'PROCESSING' | 'VALID' | 'INVALID' | 'ERROR' | 'COMMITTED';
  result_code?: string | null;
  error_detail?: string | null;
};

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function verifyAndSaveSriCredentials(
  request: Requester,
  basePath: string,
  credentials: { username: string; password: string },
  onProgress?: (message: string) => void,
) {
  onProgress?.('Enviando credenciales al descargador seguro…');
  const started = await request(`${basePath}/credentials/check`, {
    method: 'POST',
    body: JSON.stringify(credentials),
  }) as CredentialCheck;

  // El validador exclusivo limita la navegación a un minuto. Damos margen al
  // arranque de Chromium, pero nunca dejamos el formulario bloqueado durante
  // los cinco minutos de caducidad del secreto temporal.
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (attempt > 0) await wait(2_000);
    const check = await request(`${basePath}/credentials/check/${encodeURIComponent(started.id)}`) as CredentialCheck;

    if (check.status === 'PENDING') {
      onProgress?.('Esperando al descargador SRI…');
      continue;
    }
    if (check.status === 'PROCESSING') {
      onProgress?.('Verificando usuario y clave directamente en el SRI…');
      continue;
    }
    if (check.status === 'INVALID') {
      throw new Error('Usuario o clave SRI incorrectos. Revisa los datos e inténtalo nuevamente.');
    }
    if (check.status === 'ERROR') {
      throw new Error(check.error_detail || 'El SRI no pudo confirmar la clave en este momento. Inténtalo nuevamente.');
    }
    if (check.status === 'VALID') {
      onProgress?.('Acceso confirmado. Guardando credencial cifrada…');
      return request(`${basePath}/credentials/check/${encodeURIComponent(started.id)}/commit`, {
        method: 'POST',
        body: '{}',
      });
    }
    if (check.status === 'COMMITTED') return check;
  }

  throw new Error('El SRI no respondió dentro de dos minutos. No se guardó la contraseña; inténtalo nuevamente.');
}
