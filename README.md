# Sistema de Gestión Atlas

Aplicación académica para administrar empresas, clientes, contratos y documentos. La interfaz está implementada en React; el API usa Node.js/Express y PostgreSQL. El sistema incorpora roles por empresa, validación de datos, descargas privadas, enlaces de lectura temporales y una bitácora append-only encadenada con hashes.

> **Alcance:** una implementación técnica o una suite aprobada no certifica cumplimiento de ISO, leyes chilenas, WCAG, disponibilidad mensual ni aptitud para producción. Revisar [la matriz de trazabilidad y sus brechas](docs/GUIA_DEFENSA_EVALUACION_2.md); la aceptación legal y varias verificaciones requieren evidencia del responsable del tratamiento, del entorno de despliegue y de usuarios reales.

## Requisitos

- Node.js 22.12 o posterior y npm.
- Docker Desktop con el motor Linux activo para el entorno local recomendado.
- Google Chrome para la automatización Selenium IDE.
- PostgreSQL 17 para una instalación sin Docker.

## Levantar entorno local con Docker

1. Copia `.env.example` a `.env`.
2. Sustituye todos los valores `replace-*` y el placeholder de `BACKUP_ENCRYPTION_KEY` por secretos únicos. Para crear valores aleatorios con Node:

   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```

   Usa claves base64url distintas para PostgreSQL y JWT; usa una clave Base64 de 32 bytes para respaldos. Conserva los secretos fuera del repositorio. `MIGRATION_DATABASE_URL` usa el rol administrador; la aplicación usa el rol limitado `atlas_app`.
3. Inicia PostgreSQL y la aplicación:

   ```powershell
   docker compose up --build -d
   ```

   La API está en `http://localhost:3000`. Crea la primera empresa desde “Crear empresa y cuenta administradora”; esa cuenta obtiene el rol Administrador.

Los datos de demostración son opcionales y solo para desarrollo. En el entorno local pueden cargarse con `docker compose exec app npm run db:seed`; las credenciales se muestran en la salida del comando y no deben usarse en producción. La aplicación no expone la carpeta privada de documentos como ruta estática.

## Desarrollo y migraciones

`npm install` instala dependencias; `.env` se carga automáticamente. Configura `DATABASE_URL` con el rol de aplicación y `MIGRATION_DATABASE_URL` con una cuenta autorizada para DDL:

```powershell
npm run db:migrate
npm run db:seed
npm start
```

Para desarrollo visual con Vite, inicia Express en una terminal (`npm start`) y Vite en otra (`npm run dev`). Vite usa un proxy local `/api`; el CORS predeterminado permite los orígenes locales 3000 y 5173. `npm run build` genera `frontend/dist`.

El esquema está en [database/schema.sql](database/schema.sql). Las migraciones se ejecutan antes de iniciar el contenedor. Los documentos se guardan bajo `UPLOAD_DIR`, con nombres aleatorios y permisos restrictivos. La descarga normal requiere una sesión y un tenant autorizado; los enlaces compartidos son de solo lectura, se guardan como hashes y vencen a las 24 horas.

### Importar datos del sistema JSON anterior

Haz una copia de seguridad del JSON y de `uploads` antes de migrar. Apunta `MIGRATION_DATABASE_URL` a una base PostgreSQL cuyo esquema ya esté migrado y cuyos datos estén vacíos; el importador aborta si encuentra empresas, usuarios, clientes o contratos existentes. No modifica el origen:

```powershell
$env:JSON_IMPORT_FILE = "C:\ruta-segura\data.json"
$env:LEGACY_UPLOAD_DIR = "C:\ruta-segura\uploads"
npm run db:import-json
```

Los documentos se copian solo cuando su tamaño, extensión y firma coinciden con un formato permitido. El reporte muestra documentos omitidos y RUT heredados inválidos para que se corrijan; los registros heredados se preservan sin ocultar esa observación. Verifica el reporte y el respaldo antes de habilitar el nuevo sistema.

## Pruebas y evidencia

Configura `TEST_DATABASE_URL` en `.env` para una base PostgreSQL dedicada a pruebas. Cada ejecución crea un esquema temporal aleatorio, aplica el esquema, usa datos aislados y elimina solamente ese esquema al finalizar.

```powershell
npm run test:unit
npm test
npm run test:ui
npm run test:all
```

- `npm run test:unit`: pruebas unitarias de reglas de RUT/fechas y cifrado de respaldos; no requiere PostgreSQL.
- `npm test`: ejecuta las pruebas unitarias y de integración API contra PostgreSQL.
- `npm run test:ui`: compila React y ejecuta Selenium IDE en Chrome headless, incluyendo el registro de empresa/administrador.
- Para ver Chrome durante la ejecución en PowerShell: `$env:SELENIUM_HEADLESS = "false"; npm run test:ui; Remove-Item Env:SELENIUM_HEADLESS`. Omite `headless` solo para esa ejecución; CI conserva el modo headless.
- `npm run test:all`: ejecuta ambas suites.
- `npm run test:load`: ejecuta el perfil confirmado de 200 usuarios virtuales por cinco minutos y falla si hay errores o el P95 alcanza 300 ms. Es una medición de ese entorno, no evidencia de disponibilidad mensual.

Los reportes se generan en `tests/test_results.json`, `tests/selenium-results/` y `tests/load_results.json`; cada reporte indica si se completó o quedó bloqueado/interrumpido. El perfil de carga puede correrse manualmente o cada semana con el workflow de rendimiento; la aceptación requiere un reporte completado/aprobado en el entorno acordado.

La suite Selenium genera un reporte JSON por ejecución y `tests/selenium-results/latest-status.json` indica el resultado, el modo de Chrome y la carpeta de evidencia. Los comandos `captureEvidence` de la suite guardan capturas PNG de los estados aprobados (Admin, Editor, login inválido y registro) en `tests/selenium-results/evidence-<fecha>/`; los fallos también generan capturas en `failures/`.

El proyecto Selenium IDE importable está en [tests/atlas-ui.side](tests/atlas-ui.side). La automatización de navegador actual usa Chrome; no certifica WCAG ni sustituye pruebas con teclado/lector de pantalla, otros navegadores o las cinco personas usuarias requeridas por el ERS.

## Respaldos y restauración

Configura `BACKUP_ENCRYPTION_KEY` (clave Base64 de 32 bytes), un directorio de respaldo protegido y credenciales PostgreSQL autorizadas. `npm run db:backup` crea un archivo autenticado AES-256-GCM y retiene 30 días de respaldos con el patrón conocido. Programa la ejecución diaria con el planificador del entorno. No guardes respaldos en Git.

La restauración reemplaza objetos de la base destino y requiere confirmación explícita:

```powershell
$env:RESTORE_FILE = "C:\ruta-segura\backups\atlas-20261128T180000Z.dump.enc"
$env:CONFIRM_DATABASE_RESTORE = "YES"
npm run db:restore
```

Para comprobar la recuperación sin tocar la base principal, ejecuta el simulacro con una URL administrativa autorizada. Usa `RECOVERY_TEST_ADMIN_URL` o, si no está definida, `MIGRATION_DATABASE_URL` del `.env`. El comando crea una base efímera con nombre aleatorio `atlas_recovery_test_*`, carga datos sintéticos Atlas, crea un respaldo cifrado, elimina y restaura un esquema temporal, inicia la API contra la base efímera, verifica `/api/health` y los datos, y finalmente elimina únicamente esa base efímera. No restaura ni modifica la base indicada en la URL administrativa. Requiere permiso `CREATEDB`:

```powershell
$env:RECOVERY_TEST_CONFIRM = "YES"
$env:RECOVERY_POSTGRES_SERVICE = "postgres"
$env:RECOVERY_DOCKER_PATH = (Get-Command docker).Source
# Si la clave del .env no decodifica a 32 bytes, descomenta la siguiente línea:
# $env:RECOVERY_TEST_EPHEMERAL_KEY = "YES"
npm run db:recovery-test
Remove-Item Env:RECOVERY_TEST_CONFIRM, Env:RECOVERY_POSTGRES_SERVICE, Env:RECOVERY_DOCKER_PATH, Env:RECOVERY_TEST_EPHEMERAL_KEY
```

El reporte queda en `tests/recovery-results/recovery-<timestamp>.json`; la prueba elimina la base de datos temporal y el respaldo temporal. Los objetivos de ensayo son RPO ≤24 h y RTO ≤4 h. RPO mide la antigüedad del punto recuperable al simular la interrupción; RTO mide desde el incidente hasta que la API está disponible y los datos pasan verificaciones. Este simulacro valida PostgreSQL y el health check de la API, pero no restaura los archivos privados de `UPLOAD_DIR`; tampoco demuestra respaldos productivos diarios ni garantiza RPO/RTO en producción. La custodia de la clave de cifrado y una copia fuera del mismo host son responsabilidad operativa.

`BACKUP_ENCRYPTION_KEY` debe decodificar a 32 bytes Base64 para probar la clave operativa. Solo para validar el flujo con datos sintéticos, si la clave local aún no está configurada correctamente puedes habilitar `RECOVERY_TEST_EPHEMERAL_KEY=YES`; el simulacro generará una clave aleatoria de un solo uso y dejará explícito en el JSON que no validó la clave de despliegue. No uses ese modo para declarar continuidad de producción.

## TLS, auditoría y seguridad

En producción, la aplicación exige HTTPS. Termina TLS en un proxy confiable y configura `TRUST_PROXY=true` solo cuando el proxy sobrescribe correctamente los encabezados de protocolo; limita la exposición de PostgreSQL a la red privada. Usa `JWT_SECRET` aleatorio de al menos 32 caracteres, credenciales distintas por entorno y los secretos del gestor aprobado.

La aplicación registra eventos de negocio y seguridad en PostgreSQL; el trigger bloquea `UPDATE`/`DELETE` y cada evento incluye un hash enlazado con el anterior. Esto aporta evidencia de alteración, pero no equivale a almacenamiento externo inmutable ni a una certificación. La prueba de disponibilidad 99,5% mensual y la revisión legal requieren monitorización y aceptación fuera de la suite local.

## SonarQube

El análisis estático incluye `src`, `frontend/src` y `scripts`. Para ejecutar un análisis real se necesita un servidor accesible y un token autorizado:

```powershell
$env:SONAR_HOST_URL = "https://sonarqube.example"
$env:SONAR_TOKEN = "<configurado localmente, no lo pegues en el chat>"
npm run sonar
```

En GitHub Actions configura `SONAR_HOST_URL` y `SONAR_TOKEN` como secretos. Sin ambos secretos el workflow omite SAST y no declara aprobado el Quality Gate.

## Referencias académicas y legales

La guía relaciona criterios de la pauta con requisitos y evidencia de prueba. ISO/IEC 25010 ayuda a organizar atributos de calidad; ISO/IEC 27001 se refiere a un sistema de gestión y no certifica esta aplicación. La aplicabilidad de las leyes 21.719 y 21.663 requiere revisión jurídica y operacional; no se afirma cumplimiento legal por contar con autenticación, auditoría o borrado lógico.
