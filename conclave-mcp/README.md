# Conclave como extensión MCP de OpenCode

Port independiente de Conclave, basado en [d6a10b7](https://github.com/adndvlp/conclave/tree/d6a10b719d5fd5be8888fcfece06dc957417ffba). No es una rama que deba incorporar commits de OpenCode. El motor no importa ningún paquete de OpenCode. La dependencia entre ambos es el protocolo público MCP por stdio, más una entrada de configuración en el host.

## Qué se conserva y qué no

| Pieza original | Destino |
|---|---|
| `team/debate.ts` | `src/debate.ts`: señales, rondas paralelas, voto y ranking, extensiones, Breaking Teams y deliberación global. El motor recibe un puerto `Participant.complete`, en lugar de resolver proveedores de OpenCode. |
| `team/prompts.ts`, `team/schema.ts` | Se conservan los prompts por fase y los tipos propios; se eliminan dependencias de tipos internos del fork. |
| `team/team.ts`, `session/prompt.ts`, `processor.ts`, `status.ts`, cambios de config/UI | Se dejan fuera. El servidor devuelve una recomendación y la conversación; OpenCode controla la sesión, permisos, edición y modelo que ejecuta. El ganador recomendado no cambia el modelo ni ejecuta por su cuenta. |
| `team/cli-adapter.ts` | No se porta en esta entrega. El adaptador incluido usa endpoints compatibles con Chat Completions. No toma credenciales ni suscripciones de OpenCode. |

No se reemplazan automáticamente todos los prompts ni se intercepta la sesión. No se parchea la TUI. El modo subequipos del port divide el **debate**, no asigna procesos para editar el mismo proyecto. Limitar primero la integración a este contrato evita volver a acoplar el motor a internals. Si más adelante hace falta una UI o un comando propio, añadirlo como adaptador delgado que invoque la misma herramienta.

## Prueba e instalación local

1. Dentro de `conclave-mcp/`, con Node 24+, ejecutar `npm ci`, `npm run check` y `npm test`. Las pruebas no usan cuentas, créditos ni servicios externos.
2. Copiar `examples/conclave.json` fuera del repositorio a `conclave.local.json`, configurar dos modelos y exportar las variables de API indicadas en el archivo. Usar URLs completas de Chat Completions, sin secretos en la URL. Cada proveedor recibe la tarea y el contexto que se pase a la herramienta. No incluir archivos o secretos que no se puedan compartir con esos proveedores.
3. Combinar la entrada MCP de `examples/opencode-v2.json` (2.x) o `examples/opencode-v1.json` (1.x) con el `opencode.json(c)` existente. Sustituir las rutas absolutas. No reemplazar el resto de la configuración. Node y las variables para los modelos deben estar disponibles para el proceso que inicia OpenCode. En v2 el adaptador usa Code Mode para invocar la herramienta y el protocolo MCP legado documentado; esto no significa ejecutar OpenCode v1.
4. Verificar `opencode mcp list`. En v2 la conexión puede aparecer brevemente después de arrancar el servicio; esperar y volver a consultar el mismo servicio. Pedir en OpenCode: **«Usa la herramienta de Conclave para deliberar sobre esta tarea. Dame la recomendación, sin editar archivos todavía»**. Por defecto se ejecuta el debate normal; para Breaking Teams, pedir el modo `subteams`.
5. Repetir el ensayo de compatibilidad con un binario local mediante `node test/opencode-smoke.mjs /ruta/al/binario/opencode`. El controlador y los dos modelos de prueba son locales y sintéticos. En v1 el ensayo solo verifica la conexión. En v2 el contrato esperado no se satisface solo con un handshake: OpenCode debe recibir una recomendación de la herramienta después de cuatro respuestas de prueba.

## Destinatarios de confianza y recarga de la configuración

La primera configuración válida de cada proceso MCP fija los orígenes a los que Conclave puede enviar la tarea y el contexto, incluso sin clave API. Un origen comprende protocolo, host y puerto. En llamadas posteriores se relee la configuración: cambiar una ruta en el mismo origen está permitido; añadir un origen nuevo rechaza la llamada completa con `INVALID_CONFIG`, antes de contactar a ningún participante. Para aprobar un proveedor nuevo, revisa el archivo y reinicia el proceso MCP. Una configuración inicial inválida se puede corregir sin reiniciar. Esta protección no sustituye revisar y proteger el archivo inicial, ni separa servicios distintos alojados en un mismo origen.

Las referencias a claves se verifican además contra su origen autorizado. Para una clave personalizada, define el permiso en el entorno de lanzamiento del servidor MCP, separado del archivo de modelos. Por ejemplo, `CONCLAVE_SECRET_ORIGINS='{"CONCLAVE_PROXY_KEY":"https://proxy.example"}'` permite enviar la clave referenciada por `CONCLAVE_PROXY_KEY` a ese origen exacto; el mapa contiene nombres y orígenes, nunca valores secretos. Cambiar el endpoint en el archivo no cambia ese permiso. No uses una clave con más proveedores de los que necesitas.

## Elegir el contrato de resultado

Usa **una sola herramienta por tarea**. Ambas aceptan los mismos argumentos (`task`, `context?`, `mode?`), envían los mismos datos a los mismos participantes y comparten los límites y el único debate activo del proceso.

- **`deliberate`** conserva el JSON en texto con seis campos: `mode`, `recommended` (nombre), `converged`, `rounds` (número), `subteams` y `transcript`. Sin candidato devuelve un error clasificado, no un nombre inventado.
- **`deliberate_v2`** anuncia `outputSchema` en `tools/list`. Devuelve el mismo objeto en `structuredContent` y como JSON en `content[0].text`. `schemaVersion: 2` no depende de la versión de OpenCode. La recomendación incluye ID de participante y propuesta, el texto de esa propuesta, motivo y confianza. `coverage` mide qué parte del equipo pudo participar; `decision` indica consenso, propuesta provisional o ninguna. Todos pueden votar PASS sin fallos: el resultado es `complete / none`, con recomendación nula y sin `isError`. Si fallan todos los proveedores, el resultado es `failed / none`, con `isError: true` y códigos sin diagnósticos privados. En debate plano, si todas las respuestas carecen de una señal válida, también falla: el código v2 es `INVALID_SIGNAL`, no una abstención válida. Una formación descartada antes de volver al debate plano no oculta ese fallo. Si hubo una división válida, en cambio, el reparto de equipos ya es un resultado intermedio verificable: sin respuestas locales/globales útiles, el resultado es `partial / none`, con equipos bloqueados y recomendación nula, nunca consenso. Una recomendación provisional sigue siendo útil, pero no prueba que exista mayoría.
- `requestedMode`, `effectiveMode` y `fallbackReason` distinguen subequipos de un retorno al debate plano. Cada papeleta identifica fase, ronda, censo fijo (`eligible`), umbral y ratificaciones por ID. En la fase global el censo son **equipos**; cada representante ratifica una síntesis específica. `rounds.planned` es el plan local inicial sin la posible extensión; `run` son rondas planas o ciclos locales y `global` cuenta rondas globales, no llamadas. `budget.calls` incluye intentos/reintentos, `reservedTokens` son reservas, y `observedTokens` solo suma el uso que notificaron los proveedores (`usageReports`); no es una factura.
- `requestId` es local y aleatorio; `trace` incluye fases, rondas, intentos y códigos, nunca mensajes de error arbitrarios, prompts ni credenciales. `failures` detalla fallos que llegaron al reductor. Un error antes de entrar en una fase de debate deja `effectiveMode: null`; al interrumpirse una ronda se conserva la traza, sin inventar una papeleta completa. Un error de aplicación usa la misma estructura v2 con `error.code`. El SDK puede rechazar argumentos que no cumplen el esquema **antes** de invocar Conclave: esos errores MCP no tienen por qué incluir `structuredContent`. Una solicitud cancelada por el cliente no recibe una respuesta ficticia.
- La transcripción admite hasta 24 000 bytes UTF-8 y el resultado MCP v2 completo hasta 256 KiB (incluye ambas copias y su escape JSON). `truncated: true` identifica un recorte real de historial o traza. No se recortan a escondidas las identidades, votos ni la propuesta aprobada. Si los datos obligatorios no caben, se devuelve `RESPONSE_LIMIT` en vez de afirmar consenso sobre un texto distinto.
- El texto que devuelven los modelos sigue siendo contenido no confiable. El adaptador bloquea un eco literal de su propia clave antes de incorporarlo al historial; para claves locales cortas busca el valor como token completo. No es un filtro universal de información confidencial ni detecta secretos transformados. No envíes datos que los destinatarios no deban recibir.

## Mantenerlo al día sin merges

- Este paquete vive en `conclave-mcp/`, separado del fork histórico. No actualizar OpenCode haciendo merge de upstream: usar su binario publicado como host y verificarlo con el ensayo CLI.
- Ejecutar `npm test` y el ensayo CLI en la versión que ya funciona y en la versión nueva antes de actualizar. El workflow [Conclave MCP compatibility](../.github/workflows/conclave-mcp-compat.yml) hace eso en Linux para releases publicadas. La revisión semanal y el disparo manual de GitHub requieren que el workflow exista en la rama predeterminada; el ensayo local acepta cualquier binario.
- Si falla la versión nueva, continuar con la versión verificada. La puerta de actualización es un debate que devuelve un resultado al host; un servidor registrado no basta. Si OpenCode cambia su configuración o el transporte, ajustar ese borde, no `src/debate.ts`. No se puede garantizar que un contrato público jamás cambie.
- Para observar cada push de OpenCode en lugar de cada release, un flujo futuro puede consumir su artefacto CI para el SHA exacto (o compilarlo) y pasar el binario a este mismo ensayo. No se necesitan merges ni acceso de escritura a OpenCode.

Referencias: [catálogo del fork](https://github.com/adndvlp/conclave/blob/d6a10b719d5fd5be8888fcfece06dc957417ffba/docs/03-conclave-vs-opencode.md), [MCP en OpenCode](https://opencode.ai/docs/mcp-servers/), [OpenCode v2.6.4](https://github.com/anomalyco/opencode/releases/tag/v2.6.4). Código derivado bajo licencia MIT; véase LICENSE.

## Evidencia de este port

- Linux y Node 24.24.0: TypeScript sin errores y 5 pruebas aprobadas (señales, votación, extensiones/cancelación, subequipos, y llamada MCP real sobre stdio).
- OpenCode 2.6.4 oficial: el modelo controlador de prueba invocó Conclave vía Code Mode, el servidor llamó cuatro veces a dos modelos simulados y OpenCode recibió la recomendación. Sin proveedores reales.
- OpenCode 1.19.6 oficial: el proceso MCP se registró como conectado. No se da por comprobada la ejecución completa en 1.x.
