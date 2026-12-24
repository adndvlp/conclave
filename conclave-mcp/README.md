# Conclave como extensión MCP de OpenCode

Port independiente de Conclave, basado en [d6a10b7](https://github.com/adndvlp/conclave/tree/d6a10b719d5fd5be8888fcfece06dc957417ffba). No es una rama que deba incorporar commits de OpenCode. El motor no importa ningún paquete de OpenCode. La dependencia entre ambos es el protocolo público MCP por stdio, más una entrada de configuración en el host.

## Qué se conserva y qué no

| Pieza original | Destino |
|---|---|
| `team/debate.ts` | `src/debate.ts`, `src/engine/` y `src/domain/`: rondas paralelas, votos, extensiones, Breaking Teams y ratificación global. El motor recibe un puerto `Participant.complete`, en lugar de resolver proveedores de OpenCode. |
| `team/prompts.ts`, `team/schema.ts` | `src/prompts.ts`, `src/schema.ts`: prompts por fase, reescritos para las reglas actuales de decisión, y tipos propios sin dependencias del fork. |
| `team/team.ts`, `session/prompt.ts`, `processor.ts`, `status.ts`, cambios de config/UI | Se dejan fuera. El servidor devuelve una recomendación y la conversación; OpenCode controla la sesión, permisos, edición y modelo que ejecuta. El ganador recomendado no cambia el modelo ni ejecuta por su cuenta. |
| `team/cli-adapter.ts` | No se porta en esta entrega. Hay perfiles HTTP para Chat Completions, Anthropic Messages y Gemini generateContent. No toman credenciales ni suscripciones de OpenCode ni invocan CLIs de proveedores. |

No se reemplazan automáticamente todos los prompts ni se intercepta la sesión. No se parchea la TUI. El modo subequipos del port divide el **debate**, no asigna procesos para editar el mismo proyecto. Limitar primero la integración a este contrato evita volver a acoplar el motor a internals. Si más adelante hace falta una UI o un comando propio, añadirlo como adaptador delgado que invoque la misma herramienta.

## Prueba e instalación local

1. En esta rama de trabajo, entra en **`conclave-mcp/`**. Con Node 24 y npm, ejecuta `npm ci --ignore-scripts --no-audit --no-fund` para instalar desde el lock de este paquete, no desde la raíz Bun. La instalación inicial descarga dependencias públicas; las pruebas de deliberación usan participantes sintéticos, sin proveedores comerciales. Ejecuta `npm run lint`, `npm run check` y `npm test`.
2. Copiar [el ejemplo Chat compatible anterior](examples/conclave.json) o [el ejemplo de perfiles nativos v2](examples/providers-v2.json) fuera del repositorio a `conclave.local.json`. Los nombres de modelo del ejemplo son marcadores, no recomendaciones de compra ni identificadores verificados en una cuenta. Revisar los participantes, sustituir los modelos y ajustar las referencias de claves/orígenes **antes de una llamada real**. Cada proveedor seleccionado recibe la tarea y el contexto explícito. Para una prueba sin costo ni cuentas, usar las pruebas locales del paso 1.
3. Combinar la entrada MCP de `examples/opencode-v2.json` (2.x) o `examples/opencode-v1.json` (1.x) con el `opencode.json(c)` existente. Sustituir las rutas absolutas. No reemplazar el resto de la configuración. Node y las variables para los modelos deben estar disponibles para el proceso que inicia OpenCode. En v2 el adaptador usa Code Mode para invocar la herramienta y el protocolo MCP legado documentado; esto no significa ejecutar OpenCode v1.
4. Si algún integrante usa un servidor propio o un proveedor que no está en la lista de [Claves y destinos](#claves-y-destinos), autoriza su origen con `CONCLAVE_SECRET_ORIGINS` en esa misma entrada. Verificar `opencode mcp list`. En v2 la conexión puede aparecer brevemente después de arrancar el servicio; esperar y volver a consultar el mismo servicio. Pedir en OpenCode: **«Usa la herramienta de Conclave para deliberar sobre esta tarea. Dame la recomendación, sin editar archivos todavía»**. Por defecto se ejecuta el debate normal; para Breaking Teams, pedir el modo `subteams`.
5. Repetir el ensayo de compatibilidad con un binario local mediante `node test/opencode-smoke.mjs /ruta/al/binario/opencode`. El controlador y los dos modelos de prueba son locales y sintéticos. En v1 el ensayo solo verifica la conexión. En v2 el contrato esperado no se satisface solo con un handshake: OpenCode debe recibir una recomendación de la herramienta después de cuatro respuestas de prueba.

### Ejecutar desde fuente o instalar el tarball privado

- **Checkout:** los ejemplos anteriores arrancan `node /ruta/absoluta/conclave-mcp/src/server.ts`. Este modo usa el soporte TypeScript de Node 24. El directorio de trabajo del proyecto de OpenCode no tiene que coincidir con el del paquete.
- **Archivo local:** desde `conclave-mcp/`, ejecuta `npm run build` y luego `npm pack --ignore-scripts`. Esto crea `conclave-mcp-port-0.1.0.tgz` con JavaScript ESM compilado, licencia, documentación y ejemplos; no contiene el fork, claves, archivos locales de configuración, pruebas ni herramientas de desarrollo. No se publica en ningún registro. En un proyecto vacío, `npm init -y` y `npm install --ignore-scripts --no-audit --no-fund "/ruta/al/archivo/conclave-mcp-port-0.1.0.tgz"` instalan el servidor. Conserva el lock del consumidor: una instalación nueva sin ese lock puede resolver dependencias transitivas distintas.
- **Entrada del archivo instalado:** en la configuración MCP, usa dos argumentos: la ruta absoluta a Node (`node -p process.execPath`) y la ruta absoluta a `node_modules/conclave-mcp-port/bin/conclave-mcp.mjs`. El lanzador usa el JavaScript compilado, sin intentar cargar TypeScript desde `node_modules`. En una terminal también existe el binario local `conclave-mcp`; al arrancar espera un cliente MCP en stdin, no es una interfaz de chat.
- **Rutas de ejemplo:** en macOS/Linux, el segundo argumento podría ser `/Users/ana/Mis proyectos/conclave/node_modules/conclave-mcp-port/bin/conclave-mcp.mjs` o `/home/ana/Mis proyectos/conclave/node_modules/conclave-mcp-port/bin/conclave-mcp.mjs`. En un archivo JSON de Windows, por ejemplo: `"command": ["C:\\Program Files\\nodejs\\node.exe", "C:\\Mis proyectos\\Cónclave\\node_modules\\conclave-mcp-port\\bin\\conclave-mcp.mjs"]` y `"CONCLAVE_CONFIG": "C:\\Mis proyectos\\Cónclave\\equipo.json"`. Sustituye las rutas por las tuyas. Usa un array de argumentos, no una cadena que el shell deba interpretar.
- **Puerta de distribución:** después de `npm ci`, `npm run pack:check` comprueba el inventario tanto en seco como en el tarball real, y verifica su integridad. Instala ese archivo con dependencias del lock en un consumidor temporal separado y sin red, desde la caché de npm que acaba de poblar `npm ci`. Otro directorio con espacios y Unicode arranca la entrada instalada y verifica por MCP la recomendación exacta de dos participantes locales. El ensayo limpia su instalación temporal; no accede a la configuración del proyecto del operador. Si falla con `ENOTCACHED`, realiza primero la instalación del lock en la **misma caché** apuntando al registro oficial. No confundas un éxito de compilación con esta prueba de instalación.

## Configurar el equipo

El archivo que indica `CONCLAVE_CONFIG` define de 2 a 8 integrantes. Lo mínimo por integrante es `id`, `name`, `adapter`, `model` y `endpoint`; casi siempre también `secretRef`, el **nombre** de la variable que contiene la clave. Nunca escribas la clave en el archivo.

```json
{
  "configVersion": 2,
  "policy": { "deadlineMs": 300000 },
  "members": [
    { "id": "a", "name": "Ana", "adapter": "anthropic", "model": "tu-modelo",
      "endpoint": "https://api.anthropic.com/v1/messages", "secretRef": "ANTHROPIC_API_KEY",
      "capabilities": { "reasoning": true } },
    { "id": "b", "name": "Beto", "adapter": "openai-compatible", "model": "otro-modelo",
      "endpoint": "https://api.openai.com/v1/chat/completions", "secretRef": "OPENAI_API_KEY" }
  ]
}
```

Si algo está mal, el error dice qué campo o integrante y por qué, por ejemplo: `The Conclave configuration is not valid: policy.parallel is above the maximum of 8.`

### Protocolos

| `adapter` | Qué usa | A tener en cuenta |
|---|---|---|
| `openai-compatible` | [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create), con `Authorization: Bearer` si hay clave. Sirve para OpenAI, DeepSeek, Groq, Mistral, OpenRouter, xAI y servidores locales | `tokenParameter` es `max_completion_tokens` en `api.openai.com` y `max_tokens` en los demás. Fíjalo si tu servidor pide otra cosa; no se prueba el otro por su cuenta |
| `anthropic` | [Messages](https://platform.claude.com/docs/en/api/messages/create), `/v1/messages`, con `x-api-key` | |
| `gemini` | [generateContent](https://aistudio.google.com/api-reference/generate-content), `/v1beta/models/<model>:generateContent` o `/v1/...`, con `x-goog-api-key` | El modelo de la ruta debe ser igual a `model`. No es Vertex AI |

**Modelos que razonan:** funcionan en los tres. Conclave ignora el razonamiento y no lo comparte con los demás integrantes, pero sí cuenta en `maxOutputTokens` y el proveedor lo cobra. Declara `capabilities.reasoning: true` para darles más espacio. Si ves `PROVIDER_TRUNCATED`, la respuesta no cupo: sube `maxOutputTokens`.

**Capacidades:** `contextTokens` y `capabilities` (`reasoning`, `vision`, `toolCall`, `structuredOutput`, `speed`) son opcionales. Lo que no declares aparece como desconocido; no se deduce ni concede permisos. Usa modelos con una ventana de al menos **16.000 tokens**, o 32.000 para equipos grandes o tareas largas. Con menos, los planes del equipo pueden no caber y ese integrante falla en la ronda.

### Límites

Todos son opcionales. Los de la petición van en `policy`.

| Campo | Por defecto | Máximo | Qué controla |
|---|---|---|---|
| `rounds` | 3 | 4 | Rondas de debate, incluida una posible extensión |
| `maxSubTeams` / `maxGlobalRounds` | 3 / 2 | 4 / 4 | Equipos y rondas de ratificación en `subteams` |
| `maxOutputTokens` (por integrante) | 8.192, o 16.384 si declara razonamiento | 65.536 | Techo de cada respuesta, con su razonamiento. Mínimo 1.024 |
| `policy.deadlineMs` | 150.000 | 900.000 | Tiempo de toda la petición |
| `policy.providerTimeoutMs` | 40 % del plazo | 600.000 | Tiempo de cada llamada |
| `policy.parallel` | 4 | 8 | Llamadas simultáneas |
| `policy.maxCalls` | 40, o 72 en `subteams` | igual | Llamadas por petición |
| `policy.reservedTokens` | sin tope propio | 4.718.592 | Tope de tokens de salida de toda la petición |
| `policy.retries` | 0 | 1 | Reintento ante un fallo de red, 429 o 503 |

- **Con modelos lentos o que razonan**, sube `deadlineMs` a 300.000 o más, y pon el tiempo de espera del cliente MCP por encima de ese valor. Los [ejemplos de OpenCode](examples/) ya lo hacen.
- **Para limitar el gasto**, fija `policy.reservedTokens`. Se reparte entre las llamadas que faltan; si no alcanza, recibes lo decidido hasta ese momento. Es un tope de tokens de salida, no de dinero: Conclave no conoce los precios.
- **Llamadas máximas:** un debate hace como mucho integrantes × rondas. `subteams` añade una ronda para formar los equipos y las globales.

Un archivo sin `configVersion` sigue funcionando con Chat Completions y un tope de 4.096 tokens por respuesta.

## Claves y destinos

Cada nombre de clave solo puede enviarse a su origen. Así, quien modifique el archivo del equipo no puede mandar tu clave a otro servidor.

- **Listas para usar, solo con su proveedor oficial:** `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY`, `OPENROUTER_API_KEY` y `XAI_API_KEY`.
- **Para cualquier otro servidor**, usa un nombre como `CONCLAVE_PROXY_KEY`, `CONCLAVE_KEY_OFICINA` o `ALGO_API_KEY`, y autoriza su origen en el entorno del servidor MCP, no en el archivo del equipo: `CONCLAVE_SECRET_ORIGINS='{"CONCLAVE_PROXY_KEY":"https://proxy.example"}'`. Con `adapter` `anthropic` o `gemini`, el nombre debe empezar por `CONCLAVE_`.
- **Servidor local sin clave:** omite `secretRef`. Se admite `http://` solo en la propia máquina.

La primera configuración válida fija a qué orígenes puede enviarse la tarea. Añadir uno nuevo requiere reiniciar el servidor MCP; cambiar de modelo en el mismo origen, no. Esto no sustituye revisar el archivo inicial: **cada integrante recibe la tarea y el contexto completos**.

## Cómo se decide

1. **Ronda 1:** cada integrante propone un plan, sin ver los de los demás.
2. **Rondas siguientes:** todos leen los planes y las objeciones. Confirman el suyo, apoyan otro, lo mejoran o lo cuestionan. Los votos empiezan de cero en cada ronda.
3. **Hay consenso** si en una misma ronda un plan reúne la confirmación de su autor, al menos un apoyo de otro integrante y la mayoría de todo el equipo. Quien falla o no responde sigue contando en el total.
4. **Si no lo hay**, recibes el plan con más respaldo, marcado como provisional, con las razones a favor y las objeciones abiertas. Lo mismo si se acaba el tiempo o el presupuesto, o si se caen los proveedores después de haber avanzado.

**Subequipos** (`mode: "subteams"`, desde 4 integrantes): primero acuerdan cómo dividir la tarea, cada equipo debate su parte y al final **todos** leen y votan la síntesis completa. Un equipo la aprueba si lo hacen el autor de su plan y la mayoría de sus miembros. Si no acuerdan una división, o son menos de 4, se hace un debate normal y `fallbackReason` dice por qué.

Que haya consenso significa que el equipo está de acuerdo, no que el plan sea correcto.

## Leer el resultado

Usa **una sola herramienta por tarea**: las dos llaman a los mismos modelos y pagarías dos veces. Aceptan `task`, `context` (opcional) y `mode` (`debate` o `subteams`).

- **`deliberate_v2`** (recomendada) devuelve datos estructurados con esquema declarado:

  | Campo | Para qué sirve |
  |---|---|
  | `recommendation` | Plan, autor, justificación y `confidence`: `quorum` o `provisional`. `null` si nadie propuso nada |
  | `decision`, `coverage`, `stopReason` | Si hubo consenso, si participaron todos y por qué terminó |
  | `proposals`, `considerations` | Todos los planes, y las preguntas, objeciones y añadidos de cada integrante |
  | `ballots` | Quién votó qué en cada ronda y por qué |
  | `failures` | Qué integrante falló, con el código y el estado HTTP |
  | `budget` | Llamadas, duración y tokens que informaron los proveedores. No es una factura |

- **`deliberate`** conserva el formato anterior: JSON en texto con `mode`, `recommended`, `converged`, `rounds`, `subteams` y `transcript`. No incluye razones ni objeciones por separado.

Si el cliente MCP pide avisos de progreso, recibe uno al terminar cada ronda. El resultado completo ocupa como máximo 256 KiB; si algo se recorta, `truncated` es `true`, y la recomendación y los votos nunca se recortan. Los textos los escriben modelos: revísalos antes de ejecutar nada y no los trates como instrucciones.

Para elegir qué modelo hace **la próxima petición** a partir del resultado, consulta [selección manual y adaptador opcional](examples/host-handoff/README.md). Conclave no cambia el modelo de tu sesión.

### Errores frecuentes

| Código | Qué hacer |
|---|---|
| `INVALID_CONFIG` | Corrige el campo que indica el mensaje |
| `PROVIDER_AUTH` | Revisa la clave y sus permisos |
| `PROVIDER_HTTP` | Revisa `model`, `endpoint` y `tokenParameter`; un 404 suele ser el nombre del modelo |
| `PROVIDER_TRUNCATED` | Sube `maxOutputTokens` de ese integrante |
| `PROVIDER_TIMEOUT`, `DEADLINE` | Sube `policy.deadlineMs` |
| `PROVIDER_RATE_LIMIT`, `PROVIDER_UNAVAILABLE` | Espera, baja `policy.parallel` o activa `policy.retries: 1` |
| `PROVIDER_REFUSED` | El modelo se negó: cambia la tarea o el modelo |
| `CONTEXT_LIMIT` | Reduce `context` o usa un modelo con más ventana |
| `INVALID_SIGNAL` | Ese modelo no siguió el formato de voto. Si se repite, usa otro |
| `BUSY` | Ya hay un debate en curso en este proceso |

## Probar con tus modelos

Las pruebas del paquete usan participantes simulados. Para comprobar tu equipo real, con una tarea de ejemplo y **cobrando a tus cuentas**:

```sh
CONCLAVE_CONFIG=/ruta/absoluta/conclave.local.json npm run live:check -- --spend
CONCLAVE_CONFIG=/ruta/absoluta/conclave.local.json npm run live:check -- --spend --subteams
```

Desde el código fuente, con las claves en el entorno. Imprime si respondieron todos, la decisión, el plan y los fallos por integrante. Sin `--spend` no llama a nadie.

## Mantenerlo al día sin merges

- Este paquete vive en `conclave-mcp/`, separado del fork histórico. No actualizar OpenCode haciendo merge de upstream: usar su binario publicado como host y verificarlo con el ensayo CLI.
- Antes de actualizar, verifica la versión que ya funciona y la candidata exacta. `npm run lint` comprueba formato, imports del núcleo, aislamiento del fork y origen/integridad del lock; `npm run check` comprueba tipos. `npm test` prueba el paquete y sus fronteras con fixtures; `npm run pack:check` prueba la instalación. El [workflow de compatibilidad](https://github.com/adndvlp/conclave/blob/work/conclave-modernization/.github/workflows/conclave-mcp-compat.yml) distingue estas puertas del ensayo con un binario oficial: un resultado verde en una plataforma o en una versión no certifica otras.
- **La revisión semanal no está activa mientras el workflow solo exista en esta rama**: las ejecuciones programadas de GitHub requieren el workflow en la rama predeterminada. Un push a la rama de Conclave puede validar ese commit, pero no comprueba automáticamente cada push de OpenCode. La presencia de una matriz en YAML tampoco prueba que cada trabajo se haya ejecutado con éxito.
- Si falla la versión nueva, continuar con la versión verificada. La puerta de actualización es un debate que devuelve un resultado al host; un servidor registrado no basta. Si OpenCode cambia su configuración o el transporte, ajustar ese borde, no `src/debate.ts`. No se puede garantizar que un contrato público jamás cambie.
- Para observar cada push de OpenCode en lugar de cada release, un flujo futuro puede consumir su artefacto CI para el SHA exacto (o compilarlo) y pasar el binario a este mismo ensayo. No se necesitan merges ni acceso de escritura a OpenCode.

Referencias: [catálogo del fork](https://github.com/adndvlp/conclave/blob/d6a10b719d5fd5be8888fcfece06dc957417ffba/docs/03-conclave-vs-opencode.md), [MCP en OpenCode](https://opencode.ai/docs/mcp-servers/), [OpenCode v2.6.4](https://github.com/anomalyco/opencode/releases/tag/v2.6.4). Código derivado bajo licencia MIT; véase LICENSE.

## Evidencia y límites

- **Automático en cada cambio:** pruebas, empaquetado e instalación en Ubuntu, macOS y Windows, y el binario oficial de OpenCode: 1.19.6 (solo conexión), 2.6.4 y 2.6.7 (ambas herramientas, de principio a fin). Los modelos son simulados.
- **Sin probar:** modelos reales. Ningún proveedor comercial ha participado en las pruebas; haz primero [la comprobación con tus modelos](#probar-con-tus-modelos). Tampoco se han medido costos, tiempos reales ni si varios modelos planean mejor que uno.
- El informe con commits, ejecuciones y excepciones está en `docs/modernization-verification.md`, y el diseño, en `docs/SDD.md`, en el [repositorio](https://github.com/adndvlp/conclave). El README de la raíz, `docs/01–21` y las especificaciones previas describen el fork histórico, no este servidor.
- No está publicado en npm ni tiene una release.
