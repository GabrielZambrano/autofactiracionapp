# Operación

## Despliegue

Use un `.env` exclusivo por ambiente, HTTPS en el proxy exterior y volúmenes persistentes. Ejecute migraciones antes de habilitar tráfico. Compruebe `/health` y mantenga `SRI_ENVIRONMENT=testing` hasta completar el piloto.

## Respaldo y restauración

Ejecute diariamente `pg_dump -Fc` y archive el volumen de artefactos en el mismo punto lógico. Cifre ambos con una clave externa y copie el resultado fuera del VPS. Conserve 7 copias diarias, 4 semanales y 12 mensuales. Cada mes restaure en una base aislada y verifique conteos, claves de acceso y hashes de artefactos.

## Recuperación y rollback

Antes de desplegar, etiquete imágenes y respalde la base. Para rollback, restaure las imágenes anteriores; si una migración no es compatible, restaure el respaldo completo en una instancia aislada y cambie tráfico únicamente tras validar `/health`. Nunca edite estados de cola o secuenciales directamente.

## Rotación y alertas

La rotación de la clave maestra requiere un proceso explícito de descifrado y recifrado; no cambie la variable sin migrar datos. Vigile errores HTTP, reinicios, latencia y profundidad de colas, espacio libre, fallos SMTP/SRI y antigüedad del último respaldo válido.
