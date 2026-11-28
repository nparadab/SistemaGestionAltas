# Guía de defensa y plan de pruebas — Sistema Atlas

Asignatura: ISY1102 — Seguridad y Calidad en el Desarrollo de Software<br>
Caso académico: Sistema de Gestión Atlas, CreaLab SpA

> **Alcance y honestidad de la evidencia:** la guía se contrastó con el ERS Atlas v1.1 (13/04/2026). Se ejecutaron las pruebas unitarias, integración PostgreSQL, Selenium IDE, carga sostenida y un simulacro de restauración en este equipo. Los resultados pasan (unitarias 12/12, API 16/16, Selenium 2/2; carga 200 VU/300 s, P95 69,62 ms y 0 errores; simulacro RPO 0,375 s/RTO 1,017 s). Selenium se ejecutó en Chrome visible y guardó capturas PNG. El simulacro usó clave efímera y no incluyó archivos privados; no acredita cobertura total del ERS, cumplimiento legal ni objetivos de producción.

## 1. Relación con los criterios de evaluación

| Criterio de la pauta | Qué debe explicarse | Evidencia actual | Límite que debe reconocerse |
|---|---|---|---|
| Calidad, seguridad y cumplimiento legal | La calidad permite verificar necesidades; la seguridad protege confidencialidad, integridad y disponibilidad; el cumplimiento requiere controles técnicos, organizativos y jurídicos aplicables al tratamiento concreto. | API con autenticación, autorización, tenant, validaciones, archivos privados, auditoría encadenada y respaldos cifrados. | ISO/IEC 25010 organiza calidad e ISO/IEC 27001 es un estándar de gestión; no se certifica el proyecto. El código no sustituye evaluación legal, consentimiento/base jurídica, gestión de incidentes ni controles de operación. |
| Tipos de pruebas y propósito | Distinguir unidad, integración, sistema, aceptación, funcionales/no funcionales, SAST y pruebas dinámicas. | Reglas de dominio y cifrado con `node:test`; API contra PostgreSQL; flujos React con Selenium IDE; perfil de rendimiento automatizado; análisis SonarCloud del PR #2. | Selenium, suite HTTP y Sonar no equivalen a aceptación de usuarios, pentest o DAST exhaustivo. La aceptación del docente/usuarios y una revisión dinámica autorizada siguen pendientes. |
| Pruebas no funcionales, propósito y contexto | Asociar cada atributo con su riesgo, contexto, método y criterio medible. | Prueba de humo de 200 solicitudes simultáneas; perfil ejecutado de 200 VU por 5 min; Selenium Chrome; reglas de seguridad y cifrado de respaldos. | El perfil local tuvo P95 69,62 ms y cero errores; no acredita uptime mensual ni reemplaza evaluación WCAG/usuarios. |
| Elementos del plan y vínculo con requisitos/normas | Alcance, entorno, datos, estrategia, casos, criterios de entrada/salida, evidencias, riesgos y trazabilidad. | Matriz requisito → implementación → casos → estado, PostgreSQL aislado por esquema y reportes locales de unitarias, API, Selenium y carga. | La ejecución local no es un resultado de CI ni reemplaza la aceptación formal; registrar y entregar los reportes junto con la evaluación. |
| Cobertura, pertinencia y coherencia | Explicar qué requisitos tienen evidencia, si el método es apropiado y qué brechas quedan frente a estándares y obligaciones. | Análisis en secciones 3–4 y casos CP/UI/load de esta guía. | 16/16 API y otras suites aprobadas no equivalen a cobertura total del ERS, cobertura de código ni cumplimiento legal. |

## 2. Plan de pruebas

### Objetivo y alcance

Verificar requisitos funcionales de autenticación, empresas, roles, clientes, contratos, documentos y auditoría; medir atributos no funcionales en un perfil aislado; producir resultados repetibles sin tocar la base de datos de desarrollo.

**Incluido:** pruebas unitarias, API PostgreSQL sobre esquema temporal, CRUD y aislamiento multiempresa, comprobación de documentos privados/enlaces, Selenium IDE en Chrome y perfil de 200 usuarios virtuales por cinco minutos con P95 <300 ms.<br>
**Fuera de alcance:** pentest profesional, antivirus/análisis de malware, uptime mensual observado, prueba de restauración en infraestructura final, evaluación con participantes, compatibilidad Safari/Edge verificada, aceptación formal y certificación/legal review.

### Tipos de prueba y por qué se usan

| Tipo | Propósito | Aplicación en Atlas |
|---|---|---|
| Unitaria | Verificar reglas aisladas con límites y entradas controladas. | `node:test`: checksum RUT, fechas calendario/contrato y cifrado/integridad AES-GCM de respaldos. |
| Integración/API | Verificar interacción de rutas, middleware, PostgreSQL, RBAC y persistencia. | `npm test`; cada ejecución aplica esquema y fixture en un esquema PostgreSQL temporal. |
| Sistema | Comprobar flujo de extremo a extremo en navegador real. | Selenium IDE sobre React/Chrome: login/roles, lista, contraste, errores y registro de empresa/primer Administrador. |
| Aceptación | Confirmar con usuarios/docente que el comportamiento satisface el requerimiento y el contexto. | Pendiente de ejecución y firma de aceptación; los checks automáticos no la reemplazan. |
| Estática (SAST) | Examinar código sin ejecutar la aplicación y priorizar hallazgos de seguridad/calidad. | Integración preparada con SonarScanner; requiere `SONAR_HOST_URL` y `SONAR_TOKEN`. No hay resultado real que permita declarar un Quality Gate. |
| Dinámica (DAST) | Observar el sistema ejecutándose mediante solicitudes externas y revisar respuestas/controles. | La suite hace algunas comprobaciones dinámicas de caja negra sobre HTTP, pero no equivale a un DAST exhaustivo. |
| UI/E2E con Selenium IDE | Recorrer la interfaz en un navegador real para detectar fallos de flujo, renderizado o interacción que no aparecen en pruebas API. | `tests/atlas-ui.side` puede abrirse en Selenium IDE y además se ejecuta en Chrome headless con `npm run test:ui`. |
| No funcional | Medir rendimiento, seguridad, usabilidad, compatibilidad y fiabilidad en contexto. | CP-14 comprueba 200 solicitudes simultáneas; `npm run test:load` mide 200 VU por 5 min y P95. WCAG, usuarios reales, otros navegadores y disponibilidad mensual siguen pendientes. |

### Entorno, datos y criterios

- **Entorno automatizado:** Node.js 22.12+, Express, React compilado, PostgreSQL 17 y puerto HTTP efímero.
- **Aislamiento:** `npm test` requiere `TEST_DATABASE_URL` o `DATABASE_URL`, crea un esquema PostgreSQL aleatorio, carga fixture, y elimina solo ese esquema al terminar. Nunca cambia `data.json`.
- **Navegador:** `npm run test:ui` compila React, prepara un esquema PostgreSQL temporal y reproduce `tests/atlas-ui.side` en Chrome headless.
- **Evidencia:** cada caso API registra identificador, requisito, resultado, HTTP, latencia y detalle en `tests/test_results.json`.
- **Evidencia UI:** Selenium IDE Runner genera reporte JSON y capturas de estados aprobados en `tests/selenium-results/evidence-<fecha>/`, además de capturas de fallos; esta carpeta es local/temporal y está excluida de Git. La suite Selenium contiene dos escenarios; no se suma a los 16 casos API.
- **Aprobación:** pasa solo cuando la respuesta y el efecto observable satisfacen lo indicado en la matriz. Cualquier fallo hace que el comando termine con código distinto de cero.
- **Umbrales:** perfil acordado para NFR-PERF-3: 200 VU, 5 min, P95 `<300 ms` y cero errores. Resultado local: 69,62 ms/0 errores. No es SLA ni predice producción.

### Matriz automatizada

| ID | Requisito asociado* | Tipo / propósito | Caso y criterio de aceptación |
|---|---|---|---|
| CP-01 | NFR-DIS-1 | Integración / salud | API y PostgreSQL responden mediante `/api/health`. No acredita disponibilidad mensual. |
| CP-02 | RF-1.1 / NFR-SEG-9 | Autenticación | Login emite JWT válido de 15 minutos con rol y empresa. |
| CP-03 | RF-2.2 / RF-2.3 | Registro funcional | Crea empresa y primer usuario Administrador; login posterior funciona. |
| CP-04 | RB-1 | Validación/unicidad | Rechaza cuerpo JSON inválido, correo duplicado global y contraseña débil. |
| CP-05 | RF-1.1 | Seguridad de autenticación | Credenciales con payload de entrada hostil no autentican; HTTP 401. No es un pentest SQLi. |
| CP-06 | RF-3.1 / RF-3.2 / RB-4 | Autorización RBAC | Editor lee clientes, pero una mutación directa a API se rechaza con HTTP 403. |
| CP-07 | RF-4.1 / RF-4.2 / RF-4.3 | Integración / CRUD | Crea, valida RUT, busca, pagina y edita clientes; comprueba duplicidad de RUT. |
| CP-08 | RF-4.2 / RF-6.1 | Regla de negocio / auditoría | Borrado lógico excluye cliente de vista normal y genera evento auditado. |
| CP-09 | RF-3.1 / RF-3.3 / RB-4 | Administración de usuarios | Agrega miembro, cambia rol y verifica que no se quite el último admin ni la propia membresía. |
| CP-10 | RB-2 / RB-3 / NFR-SEG-4 | Aislamiento multiempresa | Deniega acceso a tenant ajeno; exige selección de empresa en cuenta multiempresa. |
| CP-11 | RF-5.1 / RF-5.4 / RB-3 | Contratos y fechas | Crea contrato futuro, rechaza fechas invertidas/cliente inexistente, calcula estado y permite edición parcial. |
| CP-12 | RF-5.2 / RF-5.3 / NFR-SEG-5 | Archivos / autorización | Rechaza contenido que no es PDF, acepta PDF de prueba, exige token para descarga y niega ruta estática. |
| CP-13 | RF-5.5 / RF-6.1 | Enlace compartido | Descarga sin sesión mediante enlace, revoca el enlace y comprueba que queda inaccesible. |
| CP-14 | NFR-PERF-3 | Concurrencia / smoke | 200 lecturas simultáneas; todas deben responder HTTP 200. Registra P95 observado, pero no es el criterio de latencia sostenida. |
| CP-15 | RF-1.2 / NFR-SEG-9 | Revocación de sesión | Reutilizar JWT después de logout da HTTP 401. |
| CP-16 | NFR-SEG-6 / RF-6.1 | Integridad de auditoría | Verifica hash por evento y que la DB impide UPDATE/DELETE en la bitácora. |
| UI-01/02 | RF-1.1 / RF-2.2 / RF-2.3 / RF-3.2 / NFR-USAB-1 | Selenium IDE / E2E | Dos escenarios: login/roles/contraste/errores y registro de empresa/primer Administrador. No certifica accesibilidad. |

### Trazabilidad completa frente al ERS v1.1

Estados: **Implementado y probado** identifica una función respaldada por una prueba que pasó en esta ejecución; **Implementado, ejecución pendiente** significa que hay código/caso, pero no se ejecutó aquí; **Parcial/externo** señala criterios operativos, legales o de aceptación aún no demostrados. No confundir código, prueba escrita y prueba ejecutada.

| Requisito ERS | Estado en el prototipo y evidencia | Brecha relevante |
|---|---|---|
| RF-1.1 | Implementado: JWT HS256 de 15 minutos; login y selección de empresa. CP-02 y Selenium. | No hay segundo factor ni sesiones persistentes/refresh, si el ERS los considera necesarios. |
| RF-1.2 | Implementado: logout registra JTI revocado en PostgreSQL. CP-15. | No hay mecanismo de refresh token; revocación requiere DB disponible. |
| RF-2.1 | Implementado: registro crea cuenta y empresa; UI Selenium. | No hay verificación por correo; confirmar si era criterio obligatorio del ERS. |
| RF-2.2 | Implementado: registro y creación de empresa por Administrador. CP-03 y Selenium. | La validación externa de datos de contacto/correos no está integrada. |
| RF-2.3 | Implementado y probado: primera cuenta obtiene rol Administrador. CP-03 y Selenium. | No hay verificación por correo; confirmar si era criterio obligatorio del ERS. |
| RF-3.1 | Implementado: Administrador consulta/agrega usuarios y membresías por empresa. CP-06/09/10. | No se envían invitaciones ni se verifica correo; la creación de cuentas nuevas usa credencial temporal ingresada por admin. |
| RF-3.2 | Implementado: RBAC aplicado en endpoints y controles de UI. CP-06 comprueba rechazo directo a Editor. | Completar tabla de pruebas negativas para cada mutación una vez ejecutadas las suites. |
| RF-3.3 | Implementado y probado: cambio/eliminación de membresía; protege autoeliminación y último Administrador. CP-09. | No cubre flujo de invitación por correo. |
| RF-4.1 | Implementado: alta de cliente con RUT canónico y validaciones. CP-07. | Campos/teléfonos deben cotejarse con el formulario exacto del ERS. |
| RF-4.2 | Implementado: lista, búsqueda, paginación, edición y borrado lógico. CP-07/08. | No incluye restauración de borrado lógico desde UI. |
| RF-4.3 | Implementado: límites, obligatoriedad, correo y checksum RUT en backend; normaliza RUT para unicidad. CP-07 y unit test. | Validez real de teléfono/dirección no se puede certificar con regex genérico. |
| RF-5.1 | Implementado: CRUD de contratos y vínculo a cliente del tenant. CP-11 cubre alta y reglas de fecha. | Falta agregar pruebas API específicas de edición y baja de contrato. |
| RF-5.2 | Implementado: límite 5 MB por archivo, extensión y firma MIME/magic bytes; documento válido/incorrecto y exceso de tamaño en CP-12. | No hay antivirus ni test de descarga <10 s medido con archivos grandes. |
| RF-5.3 | Implementado: metadatos PostgreSQL y almacenamiento privado por clave aleatoria; CP-12 niega ruta pública. | El archivo no se cifra individualmente en reposo; el cifrado del volumen depende de operación. |
| RF-5.4 | Implementado: estado distingue inicio futuro, vence en 30 días y expirado. CP-11 y pruebas unitarias. | Umbral 30 días se fijó como regla provisional; validar con responsable del ERS. |
| RF-5.5 | Implementado: URL aleatoria de descarga, hash en DB, solo lectura, 24 h, revocación y auditoría. CP-13 prueba descarga/revocación. | El vencimiento por reloj a 24 h y reutilización del mismo token no se esperan 24 h en integración; probar con reloj/DB en staging. |
| RF-6.1 | Implementado: eventos relevantes, trigger append-only y cadena SHA-256. CP-08/16. | Hash en la misma DB no protege ante administrador de DB que pueda reescribir todo; falta copia externa/inmutable y política de retención. |
| NFR-SEG-1 | Parcial: HTTPS obligatorio en `NODE_ENV=production`; documentación de proxy TLS. | Certificado, TLS/cipher suite y redirección se validan en despliegue, no aquí. |
| NFR-SEG-2 | Implementado: bcrypt con coste 12; contraseñas no retornan en API. | Falta prueba de integración específica del hash y revisión de política de contraseñas con usuarios. |
| NFR-SEG-3 | Parcial: pg_dump cifrado AES-256-GCM; documentos en directorio privado. | PostgreSQL y archivos activos necesitan cifrado de volumen y custodia/rotación operativa de claves. |
| NFR-SEG-4 | Implementado y probado: autenticación, rol y `company_id` validados en rutas; CP-06/10/12. | La suite no prueba negativamente cada endpoint de mutación. |
| NFR-SEG-5 | Parcial: SQL parametrizado, CSP, límite de payload, validación de entradas/firmas y rate limits. CP-05/12. | Sin pentest/DAST, CSRF no aplica a Bearer token; analizar XSS/headers en despliegue y antivirus. |
| NFR-SEG-6 | Implementado técnicamente: auditoría append-only y encadenada; CP-16. | No hay centralización externa, retención configurada ni pruebas de recuperación de cadena ante corrupción. |
| NFR-SEG-7 | Scripts de backup/restore cifrados; simulacro local CP-DR-01 aprobado con RPO 0,375 s y RTO 1,017 s frente a objetivos de prueba de 24 h/4 h. | Se usó clave efímera y base temporal local; no valida la clave operativa, respaldo diario, archivos privados ni objetivo en producción. Repetir con clave válida y destino representativo. |
| NFR-SEG-8 | No demostrable mediante código/pruebas. | Requiere evaluación jurídica y operacional de finalidad, base, derechos, retención y respuesta a incidentes. |
| NFR-SEG-9 | Implementado: JWT 15 min, issuer/audience, algoritmo fijo, JTI y revocación. CP-02/15. | No hay refresh token; disponibilidad/retención de DB define revocación. |
| NFR-PERF-1 | Medido mediante el perfil de carga sostenida con objetivo P95 <300 ms. | El reporte de esta ejecución obtuvo P95=69,62 ms en el entorno local; no es un SLA ni predice producción. |
| NFR-PERF-2 | Parcial/no medido. | Definir y medir carga inicial/red móvil y su umbral; el perfil de 200 VU no prueba ese criterio. |
| NFR-PERF-3 | Implementado y medido: 200 VU durante 300 s, mezcla de GET/PUT, P95 69,62 ms y cero errores. | Resultado de este equipo; repetir en infraestructura de aceptación para comparar entorno. |
| NFR-USAB-1 | Parcial: navegación responsive, idioma, etiquetas y alto contraste en Selenium. | No es auditoría WCAG ni sustituye teclado, lector de pantalla y cinco personas usuarias. |
| NFR-USAB-2 | Implementado y probado: flujo UI de creación de empresa y primer Administrador; Selenium side. | Complementar con prueba de comprensión/usabilidad de usuarios. |
| NFR-USAB-3 | Parcial: mensajes de validación visibles y confirmaciones de UI. | Falta validar comprensión con usuarios y mejorar ayuda contextual según feedback. |
| NFR-USAB-4 | Implementado parcialmente: selector/vistas cliente-contrato y filtro cliente. | Selenium no cubre todos los pasos/criterios de este flujo; confirmar con evaluación de usuario. |
| NFR-DIS-1 | No demostrable localmente. | 99,5% mensual requiere monitorización y cálculo de ventana acordada durante un mes. |
| NFR-DIS-2 | Parcial: esquema reproducible y migración inicial; Compose documenta despliegue. | Falta ventana aprobada y procedimiento de upgrade/rollback con datos. |
| NFR-COMPAT-1 | Parcial: automatización Selenium está configurada para Chrome. | Ejecutar últimas dos versiones de Firefox, Safari y Edge en CI/entornos disponibles. |
| NFR-COMPAT-2 | Parcial: estilos responsive. | Automatizar viewports concretos y comprobar operación táctil/teclado en móvil/tablet. |
| RB-1 | Decisión documentada: correo y username globalmente únicos; membresía por empresa. CP-04/10. | Registrar esta resolución como decisión formal del ERS. |
| RB-2 | Implementado: usuario puede pertenecer a varias empresas, el login exige seleccionar empresa. CP-10. | Una sesión/token corresponde a una sola empresa activa. |
| RB-3 | Implementado: contrato exige cliente activo del tenant; acceso a documento usa contrato/cliente y tenant. CP-11/12. | Faltan casos explícitos de documento perteneciente a otro tenant. |
| RB-4 | Implementado y probado: Editor no muta clientes; CP-06. | Extender pruebas negativas a cada endpoint de contrato/usuarios. |
| RB-5 | Implementado y probado: Administrador gestiona usuarios/clientes/contratos/documentos. CP-07/09/11/12. | Extender la matriz de autorización a todos los endpoints. |

### Interfaces y arquitectura requeridas

El ERS requiere React y PostgreSQL; el proyecto ahora utiliza React/Vite, Express y PostgreSQL. Se incluye Compose para entorno local y esquema SQL. Migraciones y pruebas API contra PostgreSQL se ejecutaron correctamente en el entorno local; el despliegue de producción y la operación continua requieren validación aparte.

## 3. Pruebas no funcionales: contexto, método y brechas

| Atributo | Riesgo/contexto | Método pertinente | Estado |
|---|---|---|---|
| Rendimiento | Lecturas/escrituras lentas afectan tareas cotidianas y actividad simultánea. | CP-14 verifica 200 lecturas simultáneas sin errores; `npm run test:load` ejercita 200 VU por 300 s, mezcla de lecturas y actualizaciones, P95 <300 ms y cero errores. | El smoke CP-14 es una ráfaga, no el criterio de aceptación de latencia. El perfil sostenido sí cumplió en esta sesión (P95=69,62 ms); debe repetirse en infraestructura de aceptación. |
| Capacidad/concurrencia | Ráfagas de usuarios pueden degradar el servicio. | Carga sostenida con datos de prueba, duración, mezcla, percentiles y error máximo configurados; guardar reporte. | El perfil local de 200 VU/300 s pasó con 58.620 solicitudes, cero errores y P95 69,62 ms; repetir en hardware acordado. |
| Seguridad | Acceso indebido a datos de clientes/contratos/documentos. | Casos negativos de JWT, RBAC y tenant; SQL parametrizado, CSP, revisión de dependencias y SAST. | SonarCloud PR #2 pasó el Quality Gate; revisión manual, pentest/DAST autorizado y TLS de despliegue siguen pendientes. |
| Recuperación (RTO/RPO) | Una pérdida o caída puede interrumpir servicio y perder cambios recientes. | CP-DR-01 crea una base temporal, restaura PostgreSQL cifrado, levanta la API y verifica `/api/health` y recuentos de datos. | Simulacro local: RPO 0,375 s y RTO 1,017 s; pasó los umbrales de prueba 24 h/4 h. Se usó clave efímera; no incluye archivos privados ni prueba programación diaria o producción. |
| Usabilidad/accesibilidad | Usuarios pueden tener distintas capacidades visuales/motoras. | Selenium IDE en Chrome; completar teclado, ratios WCAG, lector de pantalla y sesiones con cinco usuarios adultos mayores. | Selenium automatiza el flujo, pero no es auditoría WCAG ni evaluación de usuarios. |
| Fiabilidad/recuperación | Caída o corrupción de DB/documentos puede interrumpir servicio o causar pérdida. | Respaldo cifrado/restauración cronometrada; prueba de operación/migración; monitorización del SLO. | Recuperación de DB/API probada localmente; archivos privados, clave operativa, programación del respaldo y uptime mensual aún no demostrados. |
| Compatibilidad | Navegadores/dispositivos pueden renderizar la SPA distinto. | Matriz de últimas dos versiones de Chrome, Firefox, Safari y Edge; viewports desktop/tablet/móvil. | Chrome Selenium configurado; los demás navegadores/viewport necesitan ejecuciones y evidencia. |

## 4. Análisis de cobertura, pertinencia y coherencia

**Cobertura ejecutada:** 12 pruebas unitarias, 16 casos de integración y dos escenarios Selenium IDE aprobaron. Los casos API cubren health, autenticación, empresa, roles, clientes, contratos, archivos, auditoría, aislamiento de tenant y smoke de concurrencia. El perfil sostenido de 200 usuarios por cinco minutos registró 58.620 solicitudes, cero errores y P95=69,62 ms. El simulacro CP-DR-01 restauró PostgreSQL en una base efímera y levantó la API; usó clave efímera y no incluyó archivos privados. La suite visible guarda capturas de Admin, Editor, login inválido y registro exitoso. Son resultados de este equipo/entorno, no cobertura total del ERS ni garantía de producción.

**Pertinencia:** pruebas unitarias son adecuadas para reglas puras; HTTP contra Express + PostgreSQL es adecuado para middleware, SQL y persistencia; Selenium verifica sistema/UI; el perfil sostenido mide rendimiento en un entorno concreto. Datos por esquema aíslan la prueba. Ninguna de estas por sí sola demuestra producción.

**Coherencia normativa/legal:** ISO/IEC 25010 sirve para organizar atributos y criterios de calidad; ISO/IEC 27001 orienta un sistema de gestión y no certifica esta aplicación por usar bcrypt o RBAC. OWASP aporta categorías de riesgo, no una prueba automática de conformidad. La Ley 21.719 y la Ley 21.663 deben analizarse en su ámbito y texto aplicable. Borrado lógico no demuestra por sí solo cumplimiento de derechos de titulares ni justifica conservar datos; la finalidad, base jurídica, retención y respuesta a incidentes requieren revisión específica. La bitácora PostgreSQL append-only y encadenada aporta integridad detectable, pero sigue requiriendo respaldo externo y controles de operación.

### Criterios adicionales recomendados para precisar el ERS

Estas mejoras se proponen para una futura revisión aprobada; no se atribuyen al ERS v1.1 ni se consideran ya implementadas:

1. **Rendimiento/carga:** registrar tamaño del conjunto de datos, hardware/entorno y perfil pico adicional; el perfil sostenido ya acordado y medido fue 200 VU, 5 min, P95 <300 ms y cero errores. Aclarar con el evaluador si “usuarios” significa sesiones activas o solicitudes simultáneas.
2. **Seguridad:** fijar vigencia concreta de access token, flujo/rotación/revocación de refresh token, protección contra intentos automatizados de login, límites de carga y controles para enlaces compartidos.
3. **Datos y continuidad:** clasificar campos sensibles, mecanismo y gestión de claves para cifrado en reposo, retención/borrado, frecuencia de backups, RPO/RTO y ejercicio de restauración.
4. **Archivos/enlaces:** definir validación de contenido, autorización de descarga, expiración/revocación del enlace compartido, auditoría y condiciones de tamaño/red para el límite de 10 segundos.
5. **Accesibilidad/usabilidad:** fijar versión/criterios WCAG aplicables, tamaño mínimo de controles, contraste medible, tareas, perfil de los cinco participantes y métrica/umbral del score.
6. **Reglas ambiguas:** formalizar en el ERS la decisión ya implementada de correo/username globalmente únicos con membresías multiempresa; confirmar el umbral “vence” (provisionalmente 30 días) y definir qué ocurre al eliminar al último administrador.
7. **Aceptación legal:** identificar responsable, finalidades/categorías de datos, retención y flujo de derechos/incidentes aplicables antes de afirmar cumplimiento normativo.

**Brechas prioritarias antes de una conclusión más fuerte:**

1. Repetir integración, Selenium y perfil de carga en CI/infraestructura objetivo, conservar reportes y comprobar que el umbral siga cumpliéndose.
2. Conservar el Quality Gate SonarCloud exitoso del PR #2; complementar con revisión de seguridad manual y pruebas dinámicas autorizadas.
3. Ensayar backup y restauración en destino, medir RPO/RTO, configurar TLS/monitorización y cifrado de volúmenes/documentos.
4. Completar pruebas WCAG, teclado/lector de pantalla, cinco usuarios representativos y compatibilidad en navegadores/viewports indicados por el ERS.
5. Acordar cómo medir NFR-PERF-2 y el flujo de correo/invitaciones, y verificar el umbral 30 días de vencimiento con el dueño del requisito.
6. Solicitar revisión legal de tratamiento y normativa; no afirmar cumplimiento legal basado solo en controles técnicos.

**Dictamen:** la evidencia actual es útil para una entrega académica y demuestra controles puntuales. No demuestra cobertura completa del ERS, cumplimiento legal certificado ni preparación para producción.

## 5. Ejecución y discusión

### Suite de integración

```powershell
npm run test:unit
npm test
```

`npm run test:unit` no requiere PostgreSQL. `npm test` ejecuta primero esas pruebas y luego inicia una instancia local contra un esquema PostgreSQL temporal; requiere `TEST_DATABASE_URL` o `DATABASE_URL` y guarda los resultados API en `tests/test_results.json`.

### Automatización Selenium IDE (Chrome)

El archivo [tests/atlas-ui.side](../tests/atlas-ui.side) es un proyecto Selenium IDE importable en la extensión. Con Chrome instalado, ejecutar:

```powershell
npm run test:ui
```

Para correr ambas suites:

```powershell
npm run test:all
```

La ejecución predeterminada usa Chrome headless y también se incluye en GitHub Actions. Para demostrar visualmente los flujos en una sesión local de PowerShell, sin cambiar el comportamiento de CI:

```powershell
$env:SELENIUM_HEADLESS = "false"
npm run test:ui
Remove-Item Env:SELENIUM_HEADLESS
```

La suite crea su propio esquema temporal PostgreSQL y no usa los registros de la aplicación activa. Cada ejecución deja un reporte JSON en `tests/selenium-results/`; `latest-status.json` indica el resultado, el modo de Chrome y la carpeta de capturas. Los comandos de evidencia guardan capturas de estados aprobados en `tests/selenium-results/evidence-<fecha>/`, además de capturas de fallos. Guarda el JSON y las PNG correspondientes como evidencia.

### Análisis estático real (opcional hasta configurar servidor)

Configurar `SONAR_HOST_URL` y `SONAR_TOKEN` con credenciales de un servidor autorizado y después ejecutar:

```powershell
npm run sonar
```

El comando ahora falla de forma explícita si faltan las variables; no genera un informe aprobado simulado. En GitHub Actions, agregar esos dos secretos para que se ejecute el paso SAST.

### Puntos para la defensa oral

- Explicar que los controles reducen riesgos pero no equivalen a certificación.
- Diferenciar integración/API de pruebas unitarias, aceptación, SAST y DAST.
- Mostrar el límite de la evidencia: suite aprobada local no significa cobertura total.
- Justificar cada no funcional mediante riesgo, contexto, método y umbral.
- Presentar las brechas como mejoras verificables y no ocultarlas con un “apto para producción”.
