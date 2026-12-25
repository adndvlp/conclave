# Verificación de la modernización de Conclave

## Revisión 2 — 24 de diciembre de 2026

**Estado:** implementado y probado con participantes simulados. **Sin probar con modelos reales.**

Una auditoría posterior al cierre encontró que la primera entrega pasaba sus pruebas, pero que estas usaban participantes simulados que respondían justo lo que el motor esperaba. Con respuestas como las que documentan los proveedores, o con la forma habitual de escribir de los modelos, se perdían votos y resultados. La [sección 1.1 del SDD](SDD.md) enumera cada defecto y la regla que lo corrige.

### Qué se cambió

| Commit | Cambio |
|---|---|
| [`a849e25`](https://github.com/adndvlp/conclave/commit/a849e2545b123b2b570b9b0ee063e1d3ecb80531) | Los modelos que razonan pueden votar; topes de salida y presupuesto suficientes para el debate configurado |
| [`074e3de`](https://github.com/adndvlp/conclave/commit/074e3de71ef18f2eb8a4207f6eeec58e049bf7fe) | Se conserva el plan con más respaldo si se acaba el tiempo o el presupuesto, o si caen los proveedores; avisos de progreso |
| [`126baf6`](https://github.com/adndvlp/conclave/commit/126baf600061e506c703034244953b47d374b9c9) | Prompts completos por fase, un solo lector de votos tolerante con el formato y división en equipos que puede formarse |
| [`c68fc8e`](https://github.com/adndvlp/conclave/commit/c68fc8ec275b9544424d4f49dfa90db6da13ea65) | El autor debe confirmar su plan; el resultado incluye razones, planes y objeciones; todos ratifican la síntesis |
| [`e43398f`](https://github.com/adndvlp/conclave/commit/e43398f0d8a95d4eb7ea513c6eb40ba9507687b2) | Errores que dicen qué corregir; más nombres de clave, cada uno ligado a su origen |
| [`335a570`](https://github.com/adndvlp/conclave/commit/335a57032ab5a546501e22f63b939e2834518593) | La ventana para confirmar el cambio de modelo empieza al recibir el resultado, no antes de deliberar |
| [`a85f5b3`](https://github.com/adndvlp/conclave/commit/a85f5b3a932c9063f7afbd071a9e3abc734b18e3) | Comprobación optativa con los modelos del operador (`npm run live:check`) |

La documentación (SDD, README y este informe) se actualizó en el commit siguiente a estos. Todo se integró en `main` con el merge [`0c75662`](https://github.com/adndvlp/conclave/commit/0c756624058907bf586370ba515268cdd0503612), sin fast-forward y con el mismo contenido que la rama probada.

### Qué se probó

[Ejecución 51643871893](https://github.com/adndvlp/conclave/actions/runs/51643871893), sobre `a85f5b3`: todos los trabajos correctos, salvo un candidato omitido porque la última versión de OpenCode ya estaba en la lista. Los siete commits tienen su propia ejecución correcta, y también el [merge en `main`](https://github.com/adndvlp/conclave/actions/runs/51722017596).

| Sistema (Node 24.24.0) | Paquete y pruebas | OpenCode 1.19.6 | OpenCode 2.6.4 y 2.6.7 |
|---|---|---|---|
| Ubuntu 24.04 / x64 | 127 de 127 | Solo conexión | Ambas herramientas, de principio a fin |
| macOS 15 / ARM64 | 127 de 127 | Solo conexión | Ambas herramientas, de principio a fin |
| Windows Server 2025 / x64 | 127 de 127 | Solo conexión | Ambas herramientas, de principio a fin |

- El paquete privado contiene 31 archivos y se instaló sin red desde el tarball en los tres sistemas.
- `npm audit --omit=dev`: 0 avisos en las dependencias de producción el día de esta revisión.
- Los formatos de los proveedores se imitan con servidores locales, incluidas las respuestas con razonamiento, cortadas o rechazadas.

### Qué no se ha probado

- **Modelos reales (T16, AC6 parcial).** Requiere las claves del operador y su permiso de gasto. Es la prueba más importante que falta: solo ella dirá si los modelos siguen los prompts y si los subequipos se forman en la práctica. Se ejecuta con `npm run live:check -- --spend`; ver el [README](../conclave-mcp/README.md).
- Costos, tiempos y límites de uso reales, y si varios modelos planean mejor que uno.
- El cambio opcional de modelo en el host, fuera de OpenCode 2.6.7 en Linux.
- La revisión semanal automática. El workflow ya está en `main` y GitHub lo muestra activo, programado para los martes a las 13:21 UTC, pero al 25 de diciembre de 2026 aún no había tenido ninguna ejecución programada.

### Correcciones a la revisión 1

El resto del documento es el informe original y describe el commit `f642a63`. Estas afirmaciones ya no son válidas:

- **«FR01–FR07 cumplidos»:** no lo estaban. Un plan podía ganar sin la confirmación de su autor, y una ronda final fallida borraba lo decidido.
- **Consenso y ratificación global:** ahora hace falta el autor en la misma ronda, y votan la síntesis todos los integrantes, no un representante por equipo.
- **«24 576 tokens de salida reservados»:** ese tope por defecto ya no existe. Los límites actuales están en el README y en la sección 11 del SDD.
- **«T16 no ejecutado» como excepción aceptada:** ahora es un requisito pendiente, no una exclusión.
- **«`main` intacta» y «la comprobación semanal no está activa»:** eran ciertas al cierre de la revisión 1. El trabajo ya está integrado en `main`, workflow incluido.

---

## Revisión 1 — informe original

**Corte:** 23 de diciembre de 2026. **Rama:** [`work/conclave-modernization`](https://github.com/adndvlp/conclave/tree/work/conclave-modernization). **Último commit técnico publicado y probado antes de M9:** [`f642a639c39e91725daf1e6979af04aa6ad02b59`](https://github.com/adndvlp/conclave/commit/f642a639c39e91725daf1e6979af04aa6ad02b59). **Diseño canónico:** [SDD, 21 secciones](SDD.md). **Para usarlo:** [instalación, configuración y operación](../conclave-mcp/README.md).

**Dependencias de producción:** tras M8, `npm audit --omit=dev` detectó [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), aviso de severidad alta (CVSS 7,5) para Zod <4.6.6. Se actualizó la dependencia de 4.3.6 a **4.6.7** en el manifest y lock del paquete. En una instalación limpia con Node 24, la nueva consulta al registro público de npm con TLS verificado devolvió **cero avisos en todas las severidades**. Es una comprobación puntual del árbol de producción, no una certificación de seguridad.

### Resultado para el operador

Conclave ya no necesita incorporar los commits de OpenCode. Se conserva el motor que organiza a varios participantes para proponer, debatir, ratificar planes y, cuando corresponde, coordinar subequipos. OpenCode se instala y actualiza por separado; llama al motor mediante MCP por stdio. El motor recomienda una propuesta verificable, una propuesta provisional o ninguna. No edita archivos, no ejecuta la propuesta y no toma el control de la sesión.

La separación se probó con **binarios oficiales de OpenCode**, no solo con un cliente simulado. En Linux, macOS y Windows, dos releases 2.x recibieron el contenido exacto de ambas herramientas con participantes HTTP locales. Esto permite ensayar una actualización **sin fusionar el fork**; no demuestra que cualquier push futuro sea compatible ni que varios modelos escriban mejor código que uno.

### Del problema original a la solución entregada

| Problema observado en la base | Decisión implementada y dónde verificarla |
|---|---|
| El fork histórico unía debate, selección de proveedor, CLI de terceros, sesión, TUI y ejecución concurrente. Mantener todo el monorepo arrastraba cambios ajenos al motor. | Un solo paquete Node [`conclave-mcp/`](../conclave-mcp/) conserva biblioteca y transporte; ningún import de paquetes internos de OpenCode. El [README raíz](../README.md) separa las instrucciones históricas de las actuales. No se actualizaron los paquetes del monorepo mediante merge. |
| Un voto repetido, autoapoyo, coincidencias parciales de nombres o un candidato ausente podían producir un «consenso». Todos los PASS podían elegir al primero. | [Reductor](../conclave-mcp/src/domain/ballot.ts) con ID de actor/propuesta, snapshot anterior y una ratificación por actor/ronda. Censo fijo, mayoría `floor(N/2)+1`, autor elegible y al menos un apoyo externo. Empate provisional ordenado por ID, no por llegada. El [debate plano](../conclave-mcp/src/debate.ts) mantiene evidencia y distingue abstención, fallo y desacuerdo. |
| Un subequipo sin representante o la falta de respuestas globales se confundían con aprobación. El retorno al modo plano perdía su procedencia. | [Formación](../conclave-mcp/src/domain/teams.ts) por mayoría e invitaciones exactas; [coordinación](../conclave-mcp/src/engine/subteams.ts) con membresía única y mínimo dos por equipo. Se conserva la causa de retorno a debate. Los representantes ratifican una síntesis identificada, no un PASS genérico. Un equipo bloqueado impide consenso global. |
| El primer port devolvía solo una cadena JSON, cargaba respuestas completas y mezclaba datos no confiables con instrucciones. La prueba del host buscaba una palabra. | [Servidor](../conclave-mcp/src/server.ts) con dos herramientas, un solo ciclo de vida y una sola ejecución por petición. [Resultado v2](../conclave-mcp/src/transport/result-v2.ts), [política de recursos](../conclave-mcp/src/policy.ts), [prompts](../conclave-mcp/src/prompts.ts) y límites de lectura **antes** del parseo. El [ensayo OpenCode](../conclave-mcp/test/opencode-smoke.mjs) comprueba identidad, propuesta, consenso y número de llamadas. |

#### Arquitectura y contratos efectivos

1. **Entrada:** el host entrega una tarea y, solo si se selecciona, contexto. La [configuración local](../conclave-mcp/src/config.ts) define 2–8 integrantes, identidad, proveedor y límites. Los [descriptores](../conclave-mcp/src/domain/descriptor.ts) no adivinan capacidades ni confieren permisos.
2. **Deliberación:** las rondas paralelas usan el mismo snapshot; el orden de retorno no decide el resultado. En v2, `coverage` (completa/parcial/fallida) es independiente de `decision` (consenso/provisional/ninguna). Todos los PASS válidos dan `complete / none` y recomendación nula, no un fallo; una caída total da `failed / none` y error. Puede existir consenso con cobertura parcial solo si el quórum sigue siendo real.
3. **Proveedores:** la [factoría explícita](../conclave-mcp/src/adapters/factory.ts) selecciona Chat Completions compatible, Anthropic Messages o Gemini generateContent, con roles, campos, motivos de fin y uso diferenciados. Config antigua sin versión: Chat-compatible; v2: perfil discriminado y estricto. Sin detección de proveedor por marca, segunda API de pago de reserva ni uso de credenciales del host.
4. **Salida:** `deliberate` preserva seis campos de éxito en JSON de texto, incluido `rounds` numérico; ausencia de ganador devuelve error clasificado. `deliberate_v2` anuncia esquema y entrega el mismo valor en `structuredContent` y texto: IDs, propuesta, justificación, modo solicitado/efectivo, votos/censo, fallos, rondas, subequipos, presupuesto y traza. Usar **una u otra**, no ambas para la misma tarea.
5. **Ejecución:** en OpenCode estándar el operador revisa la recomendación y puede elegir manualmente el modelo con `/models`. Para una UI propia, el [componente opcional](../conclave-mcp/examples/host-handoff/README.md) acepta el resultado directo de una nueva llamada MCP vinculada a la sesión. Requiere habilitación explícita, coincidencia con una lista local y confirmación por uso. Solo cambia el modelo de la **próxima** petición por la API pública y comprueba la respuesta del host. Un fallo, una oferta caducada o un texto pegado no autorizan ejecutar. No redistribuye contexto; un turno posterior del host sí puede enviar historial al nuevo modelo.

### Evidencia de ejecución: qué pasó en cada sistema

[Run 51282775441](https://github.com/adndvlp/conclave/actions/runs/51282775441), SHA `f642a63`: **14 trabajos correctos y un candidato duplicado omitido**. Las dos resoluciones de metadatos fueron correctas ([fijas](https://github.com/adndvlp/conclave/actions/runs/51282775441/job/158414253097), [candidata](https://github.com/adndvlp/conclave/actions/runs/51282775441/job/158414253585)); la última release estable consultada era **2.6.7**, ya incluida. Las nueve combinaciones fijadas **sí se ejecutaron**:

| Runner nativo / Node 24.24.0 | Paquete privado, stdio y suite | OpenCode 1.19.6 | OpenCode 2.6.4 | OpenCode 2.6.7 |
|---|---|---|---|---|
| Ubuntu 24.04 / x64 | [105/105 + 6 Python](https://github.com/adndvlp/conclave/actions/runs/51282775441/job/158414253622) | [Solo conexión](https://github.com/adndvlp/conclave/actions/runs/51282775441/job/158414357970) | [Ambas herramientas](https://github.com/adndvlp/conclave/actions/runs/51282775441/job/158414357927) | [Ambas + handoff](https://github.com/adndvlp/conclave/actions/runs/51282775441/job/158414358082) |
| macOS 15 / ARM64 | [105/105 + 6 Python](https://github.com/adndvlp/conclave/actions/runs/51282775441/job/158414254065) | [Solo conexión](https://github.com/adndvlp/conclave/actions/runs/51282775441/job/158414358010) | [Ambas herramientas](https://github.com/adndvlp/conclave/actions/runs/51282775441/job/158414357922) | [Ambas herramientas](https://github.com/adndvlp/conclave/actions/runs/51282775441/job/158414357981) |
| Windows Server 2025 / x64 | [105/105 + 6 Python](https://github.com/adndvlp/conclave/actions/runs/51282775441/job/158414253709) | [Solo conexión](https://github.com/adndvlp/conclave/actions/runs/51282775441/job/158414357929) | [Ambas herramientas](https://github.com/adndvlp/conclave/actions/runs/51282775441/job/158414357983) | [Ambas herramientas](https://github.com/adndvlp/conclave/actions/runs/51282775441/job/158414358016) |

- **Paquete (tres SO):** instalación desde lock, verificación de formato/imports, TypeScript, suite Node sin fallos ni omisiones, build y empaquetado ESM. Cada trabajo inspeccionó **29 entradas** exactas e instaló el tarball con dependencias de producción desde caché, sin conexiones a un proveedor. Desde otro directorio con espacios y Unicode obtuvo una recomendación v2 con cuatro llamadas loopback. La entrada portátil es el binario de Node más el lanzador JS instalado; véanse los detalles del [ensayo de paquete](../conclave-mcp/scripts/pack-check.mjs). Los tarballs de este run midieron 44 944 bytes en Linux/macOS y 44 988 en Windows: no se afirma identidad binaria entre plataformas.
- **Debate vía el host real (2.x):** en cada combinación se dieron **dos tareas distintas**, una por formato. En cada tarea, el controlador del host invocó su herramienta una sola vez y recibió la propuesta exacta de Alpha y su consenso tras Alpha × 2 y Beta × 2. V2 verificó además el ID de propuesta y las dos ratificaciones. El controlador y participantes fueron sintéticos; no hubo llamadas a cuentas de modelos. 1.19.6 solo demostró registro/conexión. La comprobación histórica 2.6.6 sobre el primer port no es una fila adicional para este SHA.
- **Cambio opcional de modelo:** en el trabajo Ubuntu / 2.6.7, un [plugin de prueba](../conclave-mcp/test/opencode-handoff-smoke.mjs) ejercitó dos sesiones: una confirmación cambió el destino del siguiente turno y una denegación conservó el original; los permisos quedaron iguales. No se midió este camino con plugin real en Windows/macOS, 1.x u otra 2.x.
- **Fallos de las pruebas corregidos, no silenciados:** en [M5](https://github.com/adndvlp/conclave/actions/runs/51275739882) los códigos de color hacían parecer desconectado un host 1.x conectado. Se corrigió el lector de estado y [se repitió en verde](https://github.com/adndvlp/conclave/actions/runs/51276372566). En [el primer M8](https://github.com/adndvlp/conclave/actions/runs/51280713040) el ensayo no entregaba EOF correctamente a la CLI en Windows. Se corrigió la entrada del proceso de prueba, no se relajaron los criterios de propuesta/quórum. La [matriz tras ese arreglo](https://github.com/adndvlp/conclave/actions/runs/51281619062), en `387b15d`, pasó 14 trabajos y omitió el candidato duplicado. Después del ajuste de Zod se repitió la matriz completa en `f642a63` (tabla anterior).

### Seguridad, límites y operación

- Configuración instalada y entorno de lanzamiento son las fronteras de confianza. Tarea, contexto e intervenciones de modelos son datos; las instrucciones de sistema son estáticas. Los endpoints se validan y no se toman de las respuestas. No se aceptan redirects ni credenciales en URL. Las claves se referencian por nombres permitidos y se vinculan a orígenes autorizados fuera del archivo mutable. La primera configuración válida fija los orígenes receptores de esa instancia, incluso sin clave. Cambiar de destinatario requiere revisión y reinicio. Esto **no** protege de una configuración inicial maliciosa ni de enviar voluntariamente datos privados al proveedor correcto.
- Un debate activo por proceso; el segundo recibe `BUSY`. Cancelación cooperativa de HTTP y limpieza antes de aceptar trabajo. La política común reserva intentos y salida entre fases, equipos y reintentos: por defecto paralelismo 4, hasta 40 llamadas en plano o 72 en subequipos, 24 576 tokens de salida reservados y 150 s en total. Sin reintento por defecto. Son techos técnicos, **no** precios ni garantía de que un proveedor no haya cobrado una solicitud cancelada. `observedTokens` solo informa uso observado, no toda la facturación.
- Configuración ≤64 KiB, entrada tarea+contexto ≤32 KiB, respuesta HTTP ≤256 KiB antes de JSON, transcripción ≤24 000 bytes y resultado v2 completo ≤256 KiB. No se reemplaza un voto truncado por uno válido. La traza tiene IDs y códigos; no es un registro de prompts. La **respuesta** contiene propuestas y transcripción de modelos: que no haya telemetría no las convierte en material público.
- [Workflow](../.github/workflows/conclave-mcp-compat.yml): acciones por SHA, checkout sin credenciales persistidas, separación entre consulta de metadatos y ejecución. Valida fuente oficial, tamaño/digest del archivo, plataforma/arquitectura y versión exacta de la CLI. Los procesos de prueba usan un entorno reducido y perfiles temporales. Un cambio de major desconocido no se acepta como éxito de 1.x.
- Para actualizar: conservar el host anterior, probar una versión candidata exacta con el [smoke CLI](../conclave-mcp/test/opencode-smoke.mjs) y revisar los dos resultados 2.x antes de adoptarla. Si falla, volver a la última combinación probada. La comprobación semanal **no está activa** solo por existir el YAML en esta rama; GitHub necesita el workflow en la rama predeterminada. No hay observador de cada push de upstream. Un artefacto de un commit de desarrollo debe probarse por separado.

### Alcance, archivos y criterios de aceptación

Se modificó el paquete privado `conclave-mcp-port`, su documentación y su único workflow de compatibilidad, no los paquetes históricos de OpenCode. Node ≥24; dependencias de ejecución fijadas a `@modelcontextprotocol/sdk@1.32.3` y `zod@4.6.7`; TypeScript y tipos de Node son de desarrollo. [Manifest](../conclave-mcp/package.json), [lock](../conclave-mcp/package-lock.json), [entrada instalable](../conclave-mcp/bin/conclave-mcp.mjs), [ejemplos](../conclave-mcp/examples/) e [inventario exacto del diff](https://github.com/adndvlp/conclave/compare/bcef7517b29549169dc091a3b9ee4e97d5d509a1...f642a639c39e91725daf1e6979af04aa6ad02b59).

| Criterios del SDD (§21) | Estado y evidencia |
|---|---|
| AC1, AC8, AC9, AC10: independencia, distribución, CI, instalación | Gates de importación y empaquetado, tres instalaciones nativas y nueve ensayos oficiales arriba (T10–T13). El lint analiza los imports del paquete; no es un sandbox. El lock del consumidor determina las dependencias transitivas de su instalación. |
| AC2–AC3: FR01–FR07 | [Caracterización y divergencias históricas](../conclave-mcp/test/CHARACTERIZATION.md), [votos](../conclave-mcp/test/decisions.test.mjs), [equipos](../conclave-mcp/test/subteams.test.mjs) y [metadatos](../conclave-mcp/test/metadata-prompts.test.mjs): T01–T04 y T09. Planes, votos, disenso y asignaciones no son una demostración de corrección del programa propuesto. |
| AC4: FR08 | Asesoría por defecto; T15 con host público y pruebas de denegación, repetición de oferta, sesión incorrecta y modelo no autorizado. Selección manual en el host estándar; no se instaló una interfaz de confirmación general. |
| AC5, AC7: FR09–FR10 y MCP | [Presupuestos](../conclave-mcp/test/policy.test.mjs), [ciclo de vida](../conclave-mcp/test/lifecycle.test.mjs), [contrato v2](../conclave-mcp/test/v2-stdio.test.mjs): T05–T08, evidencia TCP local/stdio real, respuestas y errores del SDK separados. Observabilidad entregada: traza acotada por petición y avisos fijos sin datos sensibles. No se entregó un sistema externo de telemetría, niveles de logging configurables ni un benchmark estadístico de rendimiento. |
| AC6: proveedores | [Prueba mixta por stdio](../conclave-mcp/test/provider-profiles.test.mjs) y fixtures HTTP con esquemas, roles, terminación, fallos y uso por perfil (T07). T16 **no ejecutado**: sin autorización de gasto. Sin certificación del proveedor, prueba de modelo de pago o verificación de cuotas/suscripciones. |
| AC11–AC12: gobierno y entrega | Registro de SHAs y referencias remotas abajo; este informe reúne resultados y excepciones. `main` intacta. Sin release, publicación npm, redistribución de binarios ni cambio del workflow de la rama predeterminada. |

**Fuera de alcance o diferido, no “verificado”:** puentes de Codex CLI, Claude Code y Gemini CLI (T14: faltan autorización de autenticación/facturación, aislamiento de herramientas/historial y garantías de permisos); uso de suscripciones/credenciales de OpenCode o MCP sampling como sustituto; ejecución del plan ganador en el mismo turno, edición concurrente y resolución automática de conflictos; port de TUI/desktop; API OpenAI Responses independiente; persistencia entre solicitudes; pruebas de calidad comparativa, costes reales o tiempos de producción. No se generó un SBOM ni se aprobó una release pública. Para decidir publicar o incorporar el workflow en `main` hace falta una decisión aparte.

### Roadmap, identidad Git y entrega

Se verificaron el historial local y las referencias remotas. Los 13 commits enumerados (base y M0–M8, incluidos ambos arreglos de pruebas y el ajuste de seguridad) tienen **autor y committer exclusivamente `adndvlp`**, con la misma dirección noreply de GitHub; no aparecen trailers de coautoría, IA o bot. Esto verifica los metadatos Git, no afirma que existan firmas criptográficas. Todos los hitos de implementación se enviaron a la rama dedicada y están contenidos en el SHA técnico remoto verificado. `main` sigue en [`d6a10b719d5fd5be8888fcfece06dc957417ffba`](https://github.com/adndvlp/conclave/commit/d6a10b719d5fd5be8888fcfece06dc957417ffba) y `conclave-mcp` conserva la base.

| Hito | Entrega | SHA completo y commit |
|---|---|---|
| Base | Primer motor aislado vía MCP | [`bcef7517b29549169dc091a3b9ee4e97d5d509a1`](https://github.com/adndvlp/conclave/commit/bcef7517b29549169dc091a3b9ee4e97d5d509a1) |
| M0 | Auditoría, diseño y revisión de bloqueadores | [`b119cd7717a39adc7c9a86f9821e0ab1b1236315`](https://github.com/adndvlp/conclave/commit/b119cd7717a39adc7c9a86f9821e0ab1b1236315) |
| M1 | Caracterización de regresiones | [`bf5fd385a766007754fb51ae257d40bde922c65e`](https://github.com/adndvlp/conclave/commit/bf5fd385a766007754fb51ae257d40bde922c65e) |
| M2 | Consenso plano y resultados tipados | [`be8792f2250740d015d962a3686d6076631598bf`](https://github.com/adndvlp/conclave/commit/be8792f2250740d015d962a3686d6076631598bf) |
| M3 | Coordinación determinista de subequipos | [`982ff4f93072e1ff4e62620d29f3184de34fc432`](https://github.com/adndvlp/conclave/commit/982ff4f93072e1ff4e62620d29f3184de34fc432) |
| M4 | Presupuestos, fronteras de confianza, cancelación y limpieza | [`34b32fbe73dab604724e8b8e7dc84ae1fd856937`](https://github.com/adndvlp/conclave/commit/34b32fbe73dab604724e8b8e7dc84ae1fd856937) |
| M5 | Contrato MCP v2 y compatibilidad normal legacy | [`893baaae4dceabb5c758e59b51a255e5eb92ce57`](https://github.com/adndvlp/conclave/commit/893baaae4dceabb5c758e59b51a255e5eb92ce57) |
| M5, corrección | Reconocer estado de conexión coloreado sin aceptar desconexión | [`37255c79a3dd47f9ab66da65ded95490236c5fce`](https://github.com/adndvlp/conclave/commit/37255c79a3dd47f9ab66da65ded95490236c5fce) |
| M6 | Tres perfiles de proveedor explícitos | [`fbaaa1ab2b343f080e3ac997e3f2cec628ca9195`](https://github.com/adndvlp/conclave/commit/fbaaa1ab2b343f080e3ac997e3f2cec628ca9195) |
| M7 | Handoff público opcional y metadatos declarados | [`f52e5bc926dea5716bd4597bfb91e500b13159a3`](https://github.com/adndvlp/conclave/commit/f52e5bc926dea5716bd4597bfb91e500b13159a3) |
| M8 | Empaquetado privado y matriz CI nativa | [`54ecd045d14fa4c13fd111c96820bd5b649f406c`](https://github.com/adndvlp/conclave/commit/54ecd045d14fa4c13fd111c96820bd5b649f406c) |
| M8, corrección | Entregar EOF al ensayo CLI multiplataforma | [`387b15d8941a37802b1a3c167168c67285641122`](https://github.com/adndvlp/conclave/commit/387b15d8941a37802b1a3c167168c67285641122) |
| Cierre técnico | Actualizar Zod y el lock; auditoría de producción sin avisos conocidos | [`f642a639c39e91725daf1e6979af04aa6ad02b59`](https://github.com/adndvlp/conclave/commit/f642a639c39e91725daf1e6979af04aa6ad02b59) |

**M9:** cierre documental, sin cambios de código. El SHA de este propio commit no puede incluirse en el contenido que lo determina. La confirmación de envío debe aportar ese SHA y enlace después de crearlo; puede consultarse en el [historial de este informe](https://github.com/adndvlp/conclave/commits/work/conclave-modernization/docs/modernization-verification.md). No se presenta el commit técnico anterior como si fuera el SHA del informe.
