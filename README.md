# Seguimiento del préstamo familiar

Aplicación para consultar el préstamo y registrar pagos. El supervisor puede ver el progreso; solo el administrador puede editarlo. Las sesiones duran ocho horas y se guardan en una cookie `HttpOnly`.

## Desplegar en Vercel

1. Sube esta carpeta a un repositorio privado en GitHub o importa el proyecto con Vercel CLI.
2. En Vercel, crea un proyecto e importa el repositorio. Usa el framework **Other**.
3. En **Storage > Marketplace**, conecta una base de datos Upstash Redis al proyecto.
4. En **Storage**, crea un almacén **Vercel Blob** con acceso **Private** y conéctalo a Production y Preview. El proyecto usa la autenticación OIDC de Vercel para acceder al almacén; no copies tokens al repositorio.
5. En **Settings > Environment Variables**, agrega las variables de autenticación:
   - `ADMIN_USER`: nombre de usuario del administrador (por ejemplo, `admin`).
   - `ADMIN_PASSWORD_HASH`: hash scrypt de la contraseña del administrador.
   - `SUPERVISOR_USER`: nombre de usuario del supervisor (por ejemplo, `almoscor`).
   - `SUPERVISOR_PASSWORD_HASH`: hash scrypt de la contraseña del supervisor.
   - `SESSION_SECRET`: secreto aleatorio de al menos 32 caracteres.
6. Si Vercel no agregó automáticamente las credenciales de Upstash, configura `KV_REST_API_URL` y `KV_REST_API_TOKEN` usando los valores privados de Upstash. El prefijo personalizado `UPSTASH_REDIS_REST` también es compatible. No publiques los tokens ni los incluyas en el código.
7. Selecciona los entornos **Production**, **Preview** y **Development** según corresponda y vuelve a desplegar.

Para generar un secreto de sesión desde PowerShell:

```powershell
$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
[Convert]::ToBase64String($bytes)
```

Las contraseñas se validan con scrypt; configura únicamente sus hashes, no las contraseñas en texto claro. Los hashes deben tener el formato `scrypt$<salt-base64url>$<hash-base64url>`, con 16 bytes aleatorios de salt y una salida scrypt de 64 bytes. No pongas contraseñas ni hashes en el repositorio. Sin las variables de autenticación y la conexión a Redis, el acceso y el guardado no funcionarán.

## Reglas de pago

- El préstamo es de $13.800.000. Se estiman $150.000 en cargos bancarios, distribuidos entre 31 débitos de $450.000; la aplicación muestra por separado el abono al préstamo y el cargo estimado.
- La primera cuota vence el 14 de enero de 2027; luego vence el día 14 de cada mes.
- Las cuotas no se marcan pagadas automáticamente. El administrador marca la casilla después de recibir cada pago e ingresa la fecha real del pago.
- Cada cuota marcada se guarda en la base de datos y se resta del saldo pendiente. El supervisor solo puede consultar el progreso.
- El administrador puede adjuntar por cuota un comprobante privado en PDF, JPG, PNG o WebP de hasta 3 MB. El supervisor puede verlo desde su sesión.
- La mora es de $5.000 por día de atraso.
