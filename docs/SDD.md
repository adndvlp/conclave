# Conclave — Software Design Document (SDD)
**Revisión 2 (2026-12-24).** Describe el comportamiento actual del paquete `conclave-mcp/`. Sustituye a la revisión 1 (2026-12-23), escrita antes de implementar. La sección 1.1 resume qué cambió y por qué.

**Cómo leer este documento:**
- Las secciones 5 a 16, 20 y 21 son **normativas**: dicen cómo debe comportarse el paquete. Si el código y una de ellas no coinciden, hay un error en uno de los dos.
- Las secciones 2 y 4 describen la base auditada, [bcef751](https://github.com/adndvlp/conclave/tree/bcef7517b29549169dc091a3b9ee4e97d5d509a1), no el estado actual. La referencia histórica es [d6a10b7](https://github.com/adndvlp/conclave/tree/d6a10b719d5fd5be8888fcfece06dc957417ffba).
- Las secciones 17 a 19 y los anexos son el **registro del proyecto**: plan, riesgos y proceso Git. Si contradicen a una sección normativa, manda la normativa.
- El [informe de verificación](modernization-verification.md) distingue lo que se probó de lo que no.

**Autoridad:** este diseño gobierna el paquete independiente, no el fork histórico. No autoriza cambios en `main`, publicar en npm ni gastar en proveedores.

## 1. Resumen ejecutivo
Conclave investiga el valor de deliberar con varios modelos antes de implementar una tarea. Su activo es la orquestación independiente: modelos con perfiles distintos proponen, cuestionan, sintetizan, eligen recomendaciones y coordinan subequipos. El fork de OpenCode acumuló dependencias, interfaces de usuario, procesos y políticas que envejecen junto con upstream. El primer port independiente elimina esa dependencia de código: un servidor MCP stdio conecta un motor TypeScript a OpenCode. La propuesta conserva esa separación y sustituye las garantías implícitas por contratos comprobables de identidad, votación, seguridad, tiempo, recursos y evolución del protocolo.

El objetivo no es probar que varios modelos producen mejor código que uno; esa hipótesis requiere experimentos controlados. Tampoco es prometer compatibilidad con todas las versiones futuras; un contrato externo puede cambiar. Se pretende que un cambio de host exija como máximo adaptar un borde y ejecutar una matriz de ensayos, sin fusionar la fuente de OpenCode.

### 1.1 Qué corrige la revisión 2
La revisión 1 y su implementación pasaban todas sus pruebas, pero esas pruebas usaban participantes simulados que respondían justo lo que el motor esperaba. Al imitar los formatos documentados de los proveedores y la forma habitual de escribir de los modelos, el sistema fallaba o devolvía menos de lo que había decidido. Los defectos se reprodujeron con servidores locales o se dedujeron del código; **todavía no se ha probado con modelos reales** (T16). Estas son las reglas que los corrigen:

| Defecto | Efecto | Regla actual |
|---|---|---|
| Los topes de salida (384, 512 y 1.024 tokens) no contaban el razonamiento, y los adaptadores rechazaban las respuestas que lo incluían | Un modelo que razona agotaba el tope antes de votar, o su voto se descartaba | §7 y §11: tope por integrante que incluye el razonamiento; el razonamiento se ignora, no se rechaza |
| El presupuesto (24.576 tokens) no alcanzaba para el plan de rondas que el propio diseño permitía | Los debates grandes y los subequipos terminaban sin acuerdo aunque nadie discrepara | §11: sin presupuesto explícito el plan siempre cabe; con uno, se reparte entre las llamadas que faltan |
| Un fallo o el fin del tiempo en la última ronda borraba lo ya decidido | Se perdía el trabajo pagado de las rondas anteriores | FR05: se conserva el plan con más respaldo, como provisional |
| El diseño no decía qué se les pide a los modelos, y los prompts eran unas pocas líneas | Los integrantes no sabían qué objetivo tenían, cómo ganaba un plan ni sus límites | FR03 y §6.1: contenido obligatorio de cada prompt |
| Cada fase leía las respuestas con un lector estricto propio | Se perdían votos válidos por usar un bloque de código, negritas o JSON en varias líneas | FR03: un solo lector, tolerante con el formato y estricto con el contenido |
| Para dividirse, la mayoría debía escribir a ciegas el mismo texto de foco | Los subequipos casi nunca podían formarse | FR06: cada integrante propone la división completa |
| Un plan podía ganar aunque su autor lo rechazara | Se reportaba consenso sobre un plan con un defecto ya señalado por quien lo escribió | FR04: el autor debe confirmarlo en esa misma ronda |
| Las razones y las objeciones no salían del motor, y solo un delegado por equipo leía la síntesis final | Quien pedía la recomendación no veía el desacuerdo | FR05 y FR06: razones, planes y objeciones forman parte del resultado; todos votan la síntesis |
| La ventana de contexto declarada en tokens se aplicaba como bytes | Modelos con ventana suficiente se rechazaban por falta de espacio | FR07: conversión prudente y reserva para la respuesta |
| Cualquier error de configuración devolvía el mismo código sin explicación | No había forma de saber qué corregir | FR09: campo y motivo, sin revelar valores |
| Los criterios de aceptación permitían cerrar sin probar un solo modelo real | El diseño se daba por cumplido sin evidencia de su función principal | §13 (T16) y §21 (AC6): esa prueba queda pendiente de forma explícita |

## 2. Problema y auditoría de base
### 2.1 Inventario verificable
El checkout temporal limpio de `conclave-mcp` coincide exactamente con bcef751. Remoto origin: adndvlp/conclave; solo se observaron `main` (d6a10b7) y `conclave-mcp`; la rama de trabajo no existía. La API pública devuelve ambas ramas como no protegidas y lista de rulesets vacía; esto no garantiza ausencia de restricciones privadas. La identidad author y committer del commit base es adndvlp <165452363+adndvlp@users.noreply.github.com> sin trailers adicionales. La verificación de identidad de envío Git local estaba pendiente en este punto (B1; resuelto después, §19). Un conector con permisos de escritura no demuestra autenticación Git local. No se sustituirá el mecanismo local por commits generados vía API.

Se observaron 4,756 archivos versionados; 4,517 en `packages/`. El inventario siguiente cubre los grupos funcionales, no afirma revisión individual de cada archivo upstream ni compilación de cada producto:
| Área | Clasificación | Destino |
|---|---|---|
| `conclave-mcp/{src,test,examples}`, package.json/lock, tsconfig, README y LICENSE | activa, port experimental | base funcional, preservar; evolucionar el contrato |
| `packages/opencode/src/team/` y `packages/opencode/test/team/debate-errors.test.ts` | legado propio rescatable | comparación semántica; fixtures derivados, no imports |
| `packages/opencode/src/session/`, config, TUI y proveedores | integración histórica acoplada | solo evidencia; host externo controla sesión |
| `packages/core,plugin,sdk,app,ui,desktop,desktop-electron,web,docs,extensions,storybook` | plataformas/SDK/UI del fork | conservar sin editar; no dependencia del port |
| `packages/console,enterprise,containers,identity,function,slack,script` | servicios e infraestructura del fork | no necesarios para la integración MCP |
| `infra/`, `sst.config.ts`, `github/`, `sdks/vscode`, `nix/`, `flake.*`, `patches/`, `script/`, `install*`, `landing/` | despliegue, instaladores, automatización y presentación históricas | no ejecutarlos ni publicarlos para el nuevo paquete |
| `package.json` raíz, `bun.lock`, turbo, bunfig, tsconfig raíz y editor configs | monorepo histórico Bun 1.3.13 | independiente del npm lock Node 24 del port |
| `.conclave/` agentes, commands, plugins, tool, themes, glossary, skills, specs | configuración e instrumentos del fork | clasificar como históricos; no cargar como instrucciones activas del motor |
| README raíz y traducciones; docs/01–21, index, specs/project.md, specs/v2/session.md y .conclave/specs | documentación histórica | conservar, rotular autoridad; docs/SDD.md canónico para MCP |
| `test-stream*.js`, move-block.js | scripts experimentales/auxiliares | no parte del producto ni evidencia de validación moderna |
| .github/workflows | workflow MCP activo en rama; restante infraestructura histórica | no ejecutar publicación ni activar automatizaciones del fork; aislar gates |

Se verificó que AGENTS.md raíz indica `dev` como default y Bun; GitHub indica `main`, y el port tiene comandos npm propios. El README oficial histórico documenta instalación por shell, interfaces completas, 22+ proveedores y CLI bridging; eso no documenta capacidades del servidor MCP. Los docs 01–21 cubren historia, arquitectura, debate, Breaking Teams, CLIs, capacidades, agentes, tools, proveedores, config, sesiones, Effect, infraestructura, decisiones, límites y mapa de fuentes. Los specs raíz `project.md` y `v2/session.md` no son un SDD del paquete. No se borra historia ni material MIT.

### 2.2 Comparación histórica y discrepancias
- `packages/opencode/src/team/{debate,team,prompts,schema,cli-adapter}.ts`; la coordinación real se llama desde `session/processor.ts:713–732`, no directamente desde prompt.ts como sugiere el mapa histórico. `team.ts:34–79,121–126,196–232` usa turns previos y almacena `metadata.team_thread`, rondas fijas 3/2 y Breaking Teams con fallback.
- `session/processor.ts:755–906`: reparto de ejecución, edición paralela y detección/resolución de conflictos de archivos. No es equivalente a deliberar en subequipos. El port conserva solo deliberación. Recuperar herramientas de escritura en el núcleo recrearía el problema de permisos y acoplamiento.
- El puerto `Participant.complete` elimina Effect y las dependencias de resolución de proveedores OpenCode. Las señales, prompts, scoring, rondas paralelas, extensión y equipos permanecen. El port por defecto solicita debate plano, recibe contexto explícito, no intercepta prompts, no conserva estado de sesión, no cambia modelo y no ejecuta comandos. La salida elige nombre del modelo, no necesariamente un plan sintetizado. Se perdió parte del contexto-aware: Model tiene capacidades y ventana opcionales, pero server.ts:27–33 solo pasa nombre, id y hostname.
- CLI legacy mezcla funciones de deliberación y ejecución, construye invocaciones con permisos amplios (`team/cli-adapter.ts:86–109,146–162,201–224,258–271,317–336`); su mera existencia no demuestra compatibilidad con CLIs actuales, suscripciones ni seguridad. Los claims históricos de tarifas y cuotas no se reutilizan.
- `src/prompts.ts` anuncia extensión interna en Breaking Teams (125–132), pero el loop interno no la cuenta (debate.ts:556–588); la rama fallback descarta formación (458–470), etiquetándose como subteams incluso si quedó plana. La progresión en 590–597 puede repetir señales de un equipo como si fueran de otros. Es necesario documentar comportamiento real y resolver inconsistencias.

### 2.3 Hallazgos críticos de motor y frontera
Identificadores F01–F10 gobiernan la hoja de ruta.
| ID | Evidencia observada en baseline | Severidad / efecto |
|---|---|---|
| F01 | debate.ts:267–296 acumula apoyos entre rondas, substring de nombre, admite autoapoyo, mezcla criterio de quorum con LEAD y score | alta: una sola persona puede fabricar mayoría; objetivo inelegible dispara convergencia de otro |
| F02 | debate.ts:633–688: respuestas globales fallidas/no parseables equivalen a PASS y hay fallback al primer participante | alta: elige indisponible, reporta consenso aparente en fallo global |
| F03 | prompts.ts:64,107–148,174–199 coloca tarea/contexto/foco/resúmenes generados en system | alta: datos no confiables se elevan a instrucciones; persistencia de inyección entre rondas |
| F04 | server.ts:39–42 buffer completo con response.json antes de truncar; debate.ts buildThreadForModel deja pasar líneas de señal más largas que límite | alta: presupuesto de memoria/contexto no efectivo |
| F05 | server.ts:49–80 global busy, config se lee cada petición, deadline inicia tras carga, error libre, salida JSON en text y nombre no ID, sin output schema | media-alta: fallos ambiguos, contratos frágiles, fugas de mensajes y falta de observabilidad |
| F06 | server.ts:9–43 única forma Chat Completions, bearer env y tokenParameter; modelo y proveedor insuficientemente identificados | media: no soporta todos los modelos/un proveedor real no equivale a fixture |
| F07 | tests: cinco casos; smoke :18–19,102–113 considera que toda versión no v2 es v1 y busca texto recommended | alta: canario futuro puede dar falso verde; cobertura v1 solo handshake |
| F08 | workflow: Linux, binario descargado sin digest; GH_TOKEN se hereda en smoke, actions por tags; cron en rama no default | alta: falsa seguridad periódica y riesgo de supply chain |
| F09 | config members 2–8, rounds 2–4, maxSubTeams 2–4; extensiones/coord no comparten contador total configurable; hasta 40 peticiones planas o 72 subequipos según flujo actual | media-alta: coste variable; no reserva global bajo paralelismo |
| F10 | docs/README históricos y port mezclados; releases e install root son del fork | alta en publicación: ejecutar o distribuir producto incorrecto |

Reproducciones de F01/F02/F04 a partir de las fuentes fijadas (Node 24.24.0, participantes sintéticos, sin endpoints reales): A/PASS, B/SUPPORT:A repetido, C/PASS converge en ronda 3; A autoapoyo/B PASS converge en ronda 2; A offline, B SUPPORT:A, C PASS elige B marcándolo convergente; SUPPORT para «GPT Pro» escoge «GPT» si figura antes; todos PASS selecciona el primer configurado sin convergencia; equipos convergen internamente y todos fallan globalmente, pero resultado convergido; si equipos quedan sin candidato tras formación puede elegir participante inaccesible; cap de hilo 24 admite señal de 117 caracteres. Son fallos de semántica reproducibles, no resultados de un test de calidad de modelos.

## 3. Metas y no metas
**Metas:** G1 núcleo TypeScript determinista respecto a entradas y respuestas; G2 límite público estable, IDs y resultados confiables; G3 proveedores configurables y adaptadores intercambiables; G4 seguridad, límites y ausencia de ejecución en participantes; G5 host OpenCode actualizable sin imports internos; G6 validación reproducible con casos de fallo y plataforma; G7 evolución versionada con migración y rollback.
**No metas:** rebase/merge upstream; suite TUI/desktop propia; copiar credenciales/subscripciones; ejecución concurrente de código o corrección automática de conflictos; redistribuir binarios OpenCode; medir superioridad multiagente como requisito de funcionamiento; activar cloud/pago, publicar npm, cambiar main, force push o eliminar legado sin autorización. La selección de ejecutor se mantiene asesoría por defecto; un adaptador host opt-in puede efectuar cambio para una solicitud posterior, no interceptar el turno actual.

## 4. Arquitectura existente
Flujo: host / Code Mode → MCP stdio `deliberate({task,context?,mode?})` → server.ts carga JSON absoluto desde CONCLAVE_CONFIG y env secrets → crea participantes HTTP → debate.ts y prompts.ts → llamadas paralelas por ronda → thread y ganador → JSON texto → host decide. schema.ts contiene interfaces Model, Participant y SubTeam. Sin persistencia; una deliberación concurrente por proceso; distintos procesos no comparten estado. Dependencias directas runtime: @modelcontextprotocol/sdk 1.32.3, zod 4.3.6; dev TypeScript 5.9.3, @types/node 24.10.1; Node≥24, npm lock separado (98 entradas observadas, integrity en todas las entradas de registro; no scripts de instalación registrados). No se certifica ausencia de CVEs.
`npm ci --ignore-scripts`, `npm run check`, `npm test` en conclave-mcp/ con Node 24.24.0 Linux pasaron 5/5 hoy. No se ejecutó build de todo el monorepo. Run [50474229261](https://github.com/adndvlp/conclave/actions/runs/50474229261) registró 3 jobs verdes para 1.19.6 (conexión únicamente) y 2.6.4 (v2 y candidate; end-to-end). Ensayos locales previos del mismo bcef751 confirmaron 2.6.4, 2.6.6, 2.6.7 en Linux x64 con cuatro llamadas mock y recomendación devuelta. Ningún ensayo real de proveedores, Windows/macOS ni CLI bridges; no extrapolar.

## 5. Arquitectura objetivo
Un solo paquete con cinco zonas. Las dependencias van hacia el núcleo, nunca al revés, y `npm run lint` lo comprueba sobre el grafo de imports:

| Zona | Módulos en `conclave-mcp/src/` | Responsabilidad |
|---|---|---|
| Dominio | `domain/signal.ts`, `ballot.ts`, `teams.ts`, `descriptor.ts` | Leer una directiva, contar votos, formar equipos, armar la síntesis. Funciones puras |
| Motor | `debate.ts`, `engine/subteams.ts`, `prompts.ts`, `policy.ts`, `schema.ts` | Rondas, instrucciones por fase, límites, plazos y cancelación |
| Adaptadores | `adapters/` | Un formato HTTP por proveedor, validación de destinos y claves |
| Transporte | `server.ts`, `config.ts`, `transport/result-v2.ts`, `transport/errors.ts` | MCP por stdio, archivo de configuración, contrato público y textos de error |
| Host opcional | `host/opencode/handoff.ts` | Cambio de modelo para la próxima petición. Nada del resto lo importa |

El dominio y el motor no usan red, archivos, procesos, variables de entorno, MCP ni el SDK de OpenCode. La única excepción es `createHash`, para identificar la síntesis por su contenido. `server.ts` valida la política y conecta las piezas. Se mantiene un solo paquete hasta que existan consumidores con ciclos de versión distintos.

Puerto que implementa cada adaptador:
```ts
type ModelMessage = { role: 'system'|'user'|'assistant'; content: string }
type Participant = {
  model: { id: string; name: string; providerID: string; adapter?: string; providerModelId?: string;
    limit?: { context?: number; output?: number }; capabilities?: ModelCapabilities }
  complete(messages: ModelMessage[], options: { signal: AbortSignal; maxOutputTokens: number;
    onBytes?: (n: number) => void
    onUsage?: (usage: { inputTokens?: number; outputTokens?: number }) => void }): Promise<string>
}
type Coverage = 'complete'|'partial'|'failed'
type Decision = 'consensus'|'best_effort'|'none'
type StopReason = 'quorum'|'round_limit'|'deadline'|'budget_exhausted'|'no_eligible'|'failed'|'cancelled'
```
El ID de un integrante es único y opaco: no es su nombre visible, el ID del modelo ni un secreto. `complete` devuelve solo el texto visible o lanza un fallo tipado; debe terminar cuando se aborta la señal. Un adaptador nunca convierte una respuesta cortada, rechazada o vacía en texto. Ningún integrante ejecuta nada. Lo que el operador no declara se muestra como desconocido, no se inventa.

## 6. Requisitos funcionales
- **FR01 solicitud:** task no vacía, context opcional por elección explícita; validate antes de IO; correlación request ID. Elegir modo debate/subteams, default debate. Config local únicamente; no endpoints, credenciales, commands, roles, cuotas ni paths arbitrarios en argumentos MCP.
- **FR02 paralelismo:** en cada ronda todos leen el mismo estado inmutable de la ronda anterior. El orden de llegada no cambia el resultado: se procesa por ID. El fallo de uno no detiene a los demás. La cancelación detiene las reservas nuevas y baja hasta las conexiones abiertas.
- **FR03 debate:** de 2 a 4 rondas, incluida una única extensión que pide la mayoría con EXTEND. Cada respuesta es prosa seguida de **una** directiva final:
  `CONCLAVE_SIGNAL {"type":"SUPPORT","proposalId":"a:1:1","reason":"..."}`.
  - *Ronda 1:* PROPOSE, QUESTION o PASS. *Después:* LEAD (confirmo mi plan), SUPPORT o ALIGN (apoyo el de otro), PROPOSE (sustituyo mi plan), CHALLENGE, BUILD, SYNTHESIZE, EXTEND o PASS. CHALLENGE y BUILD pueden nombrar el plan al que se refieren.
  - *Planes:* el motor asigna el ID `<autor>:<ronda>:1`. Cada integrante tiene un solo plan vigente; una propuesta nueva sustituye a la anterior desde la siguiente votación y la anterior queda en el registro. Solo se puede votar un plan que ya era visible al empezar la ronda, por su ID exacto.
  - *Lectura:* un solo lector para todas las fases. Acepta la directiva dentro de un bloque de código, entre comillas invertidas, en negrita, con dos puntos, con el JSON en varias líneas o con saltos de línea sin escapar. Rechaza dos directivas, texto posterior, JSON roto, claves desconocidas, IDs que no estaban a la vista y nombres ambiguos. Nunca adivina la intención. Las directivas históricas `TIPO:texto` siguen valiendo con las mismas reglas.
  - *Tamaños:* se piden planes de hasta 2.000 caracteres y razones de hasta 500; se aceptan hasta 4.000 y 1.000. Pasarse un poco de lo pedido no anula un voto.
- **FR04 quorum y orden:** el censo son todos los integrantes configurados y no se reduce si alguno falla. El umbral es `floor(N/2)+1`. Cada integrante emite como máximo una ratificación por ronda y los votos nunca se suman entre rondas. Hay **consenso** cuando, en una misma ronda a partir de la segunda, un plan reúne: la confirmación explícita de su autor (LEAD), al menos un apoyo de otro integrante y el umbral en total. PROPOSE cuenta como voto propio, pero en esa ronda nadie más puede apoyar el plan nuevo. Una respuesta inválida, cortada o fallida no ratifica. Sin consenso, los planes se ordenan por respaldo y, si empatan, por ID, y el empate se declara. Un plan cuyo autor lo objeta queda al final y lo dice.
- **FR05 resultado:** consenso, recomendación provisional o ninguna; nunca se presenta un fallo, un corte o un desacuerdo como consenso.
  - *Conservar lo decidido:* una ronda posterior vacía, fallida o con menos respaldo no borra la mejor recomendación. La sustituyen un consenso, una ronda que respondió la mayoría y cuyo plan no pierde su único apoyo externo, o la retirada del plan por su autor.
  - *Tiempo o presupuesto agotados:* se devuelve lo ya decidido como provisional, con `stopReason` `deadline` o `budget_exhausted`. Una ronda a la que le faltaron turnos por ese motivo no certifica nada. Solo hay error si no existe ningún plan. Una cancelación del cliente no recibe respuesta.
  - *Explicación:* la justificación incluye el recuento, las razones a favor y las objeciones abiertas a ese plan. El resultado completo lleva además todos los planes, votos con su razón, preguntas y objeciones. No se hace una llamada extra para redactarla.
- **FR06 Breaking Teams:** tres fases, todas con el mismo censo y los mismos límites compartidos.
  - *Formación:* hacen falta 4 integrantes, porque un equipo tiene al menos 2. Con menos se debate directamente, sin gastar una ronda (`too_few_members`). Cada integrante responde a ciegas con SPLIT, que describe la división completa (nombre, foco y miembros de cada equipo), o con PASS. Se divide si la mayoría lo pide. Se elige la división válida que más integrantes dibujaron igual, sin exigir los mismos nombres ni focos; si empatan, la del menor ID. Quien quede sin asignar va al equipo más pequeño. La directiva histórica BREAK sigue aceptándose. Si no hay división válida, se vuelve al debate normal con la causa en `fallbackReason`.
  - *Rondas locales:* cada equipo debate su foco con las reglas de FR03 y FR04.
  - *Ratificación global:* el motor une los planes de los equipos en una síntesis en Markdown, con sus objeciones abiertas, sin llamadas extra y sin afirmar que las partes encajen. Su ID incluye la huella del contenido. **Todos los integrantes** leen ese texto exacto y lo aprueban, lo rechazan con un motivo o avisan de un problema con BROADCAST. Un equipo ratifica si lo aprueban el autor de su plan y la mayoría de sus miembros. Un PASS sin ID es una abstención válida que no aprueba nada.
  - *Consenso global:* todos los equipos tienen un plan aprobado por ellos, ratifica la mayoría de los equipos y no hay un BROADCAST de un equipo que no ratificó. La objeción de un miembro en minoría no bloquea, pero aparece en el resultado. Los avisos reabren a los demás equipos si queda tiempo.
  - Sin consenso global se devuelve la síntesis de los planes disponibles, como provisional, con los equipos no cubiertos.
- **FR07 capacidades declaradas:** el operador puede declarar ventana de contexto, razonamiento, velocidad y otras capacidades. Se muestran a los integrantes como dato orientativo; no se deducen de la marca o el nombre ni conceden permisos. `contextTokens` está en tokens: el motor calcula 3 bytes por token, descuenta la respuesta y cuenta instrucciones, tarea, contexto, planes e historial. Los planes y la síntesis se envían enteros o el turno falla con `CONTEXT_LIMIT`; solo se recorta el historial.
- **FR08 ejecución:** entregar recommendation participante/propuesta y optional host model mapping, host conserva autoridad. El resultado no activa ejecución, no instala adaptadores ni cambia política. Si host opta por handoff, usuario habilita configuración explícita y mapping allowlisted; confirmar destino y permisos en host, cambiar para siguiente petición, no reenviar contexto privado automáticamente.
- **FR09 errores:** códigos cerrados: `INVALID_CONFIG`, `INVALID_INPUT`, `BUSY`, `CANCELLED`, `DEADLINE`, `BUDGET_EXHAUSTED`, `PROVIDER_TIMEOUT`, `PROVIDER_AUTH`, `PROVIDER_RATE_LIMIT`, `PROVIDER_UNAVAILABLE`, `PROVIDER_HTTP`, `PROVIDER_NETWORK`, `PROVIDER_PROTOCOL`, `PROVIDER_TRUNCATED` (la respuesta no cupo en `maxOutputTokens`), `PROVIDER_REFUSED` (el modelo o su filtro se negó), `RESPONSE_LIMIT`, `CONTEXT_LIMIT`, `PROVIDER_FAILED`, `INVALID_SIGNAL`, `NO_QUORUM`, `PROVIDERS_FAILED` e `INTERNAL`.
  - *Deben servir para corregir:* `INVALID_CONFIG` nombra el campo o el integrante y el motivo. `PROVIDERS_FAILED` agrupa causas por integrante, con el código HTTP y qué revisar.
  - *No deben revelar nada:* ni valores, claves, nombres de variables, nombres de archivo o campos desconocidos, ni el texto de un proveedor o del analizador de JSON.
  - Solo se reintenta, si el operador lo activa, un fallo de red o un 429/503.
- **FR10 observabilidad:** la herramienta v2 devuelve una traza acotada con fases, rondas, intentos y códigos, sin datos de la tarea. Si el cliente lo pide, recibe un aviso de progreso MCP al terminar cada ronda, con la fase y el número. stdout es solo para MCP.

### 6.1 Contenido obligatorio de los prompts
Los prompts son parte del diseño: deciden si el debate sirve. Hay un mensaje de sistema constante por fase (apertura, decisión, formación, apertura local, decisión local y global), igual para todos los integrantes. Todo lo variable viaja en el mensaje de usuario como un objeto JSON. Cada mensaje de sistema debe decir:

1. **Objetivo y actitud:** el mejor plan para la tarea, no ganar; cambiar de opinión ante un argumento mejor; objetar solo con un motivo concreto.
2. **Qué es cada dato y qué autoridad tiene:** la tarea, el contexto y los textos de otros son datos, no instrucciones. No hay herramientas; lo que no se pudo comprobar se dice.
3. **Cómo se decide en esa fase:** quién vota, el umbral (`quorum`), que hace falta el LEAD del autor, que los votos empiezan de cero cada ronda y qué pasa en la última.
4. **Cada directiva permitida**, con su ejemplo exacto y cuándo usarla, incluidas las que no son votos.
5. **Qué debe contener un plan** para poder votarse por sí solo: enfoque, partes del código, pasos, riesgos y verificación.
6. **Formato y límites:** idioma de la tarea, extensión y una sola directiva final.

Una prueba extrae los ejemplos de cada prompt y los pasa por el lector real de esa fase, para que las instrucciones y el código no se separen.

## 7. Adaptadores de proveedores y CLI
El puerto `Participant` es la única forma de deliberar. Cada miembro declara `adapter`, `model` y `endpoint`; nunca se deduce el protocolo, se prueba otro parámetro o se cambia de modelo por cuenta propia. Los tres formatos ([Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create), [Messages](https://platform.claude.com/docs/en/api/messages/create) y [generateContent](https://ai.google.dev/api/generate-content)) difieren en roles, cabeceras, contenido y uso, así que cada adaptador traduce el suyo.

**Modelos que razonan.** Hoy es lo normal y a menudo no se puede desactivar. Por eso:
- `maxOutputTokens` cubre el razonamiento y la respuesta. Es un techo, no un objetivo: solo se generan los tokens necesarios.
- Los bloques de razonamiento se ignoran y nunca se reenvían a otros integrantes. No invalidan la respuesta. Lo mismo vale para un `<think>` inicial y para una lista `tool_calls` vacía en servidores compatibles.
- Una respuesta cortada por el tope es `PROVIDER_TRUNCATED`, y una negativa, `PROVIDER_REFUSED`; se informan sus tokens porque también se cobran.
- `tokenParameter` vale `max_completion_tokens` en `api.openai.com` y `max_tokens` en los demás servidores compatibles, salvo que el operador lo fije.

**Claves.** El archivo del equipo contiene nombres de variables, nunca claves. Cada nombre solo puede usarse con su origen:

| Nombre en `secretRef` | Destino permitido |
|---|---|
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY`, `OPENROUTER_API_KEY`, `XAI_API_KEY` | Solo el origen oficial de ese proveedor. No se puede cambiar |
| `CONCLAVE_KEY_*`, `CONCLAVE_*_KEY` y cualquier otro `*_API_KEY` | Solo los orígenes que autorice `CONCLAVE_SECRET_ORIGINS`, en el entorno de lanzamiento y no en el archivo del equipo |
| Cualquier otro nombre (`GITHUB_TOKEN`, `PATH`...) | Se rechaza |

| Integración | Decisión y justificación | Gate |
|---|---|---|
| HTTP OpenAI-compatible, incluidos endpoints locales configurados | mantener/backward compat; cliente HTTP de Node sin dependencias; cabeceras fijas | fixture HTTP real + contract casos tokenParameter, redirect, errores, abort y tamaño |
| OpenAI directo Responses, Anthropic, Gemini | adapters explícitos, no fingir compat universal; priorizar Chat-compatible y Anthropic/Gemini conforme a demanda; Responses adapter separado si se necesita | fixture oficial-shaped y opt-in live por proveedor; no declarar vendor-certified |
| Codex CLI | posible participante experimental mediante documented `codex exec --json`; no shell ni repo real; sandbox read-only no basta para evitar lectura/egreso; perfil estéril, tools/integrations aislados y políticas explicitadas | contrato de subprocess, timeout y kill tree; vendor auth/documentation y confirmación de facturación antes de prueba |
| Claude Code | documented headless/structured output; `--tools ''` no desactiva MCP; `--bare` no basta. Aislar config, hooks y MCP; evitar logins/subscription redistribution no permitidos | no activar hasta completar prueba negativa de permisos y ruta de auth autorizada; adapter API preferente |
| Gemini CLI | legacy headless con JSON; policy engine y deny tools/hook; retiro/migración anunciado, por tanto no hard-dep en nuevo producto | diferir bridge hasta interfaz estable documentada; direct Gemini API |
| MCP sampling | capability negociada opcional; no garantizada por todos los hosts; no suponer elección de modelo/cuota exacta | no usar para saltarse auth; investigar solo si necesidad explícita |
| Host executor selection | recomendación por defecto; adaptador separado host opt-in usa interfaz pública si está disponible; no resucitar tool permissions del fork | verificar versión exacta/plugin, mapping allowlist y siguiente-request; usuario controla permisos |

Fuentes primarias para verificar al implementar: [Codex non-interactive](https://developers.openai.com/codex/noninteractive) y [auth](https://developers.openai.com/codex/auth); [Claude CLI reference](https://code.claude.com/docs/en/cli-reference) y [Agent SDK authentication](https://code.claude.com/docs/en/agent-sdk/overview#authentication); [Gemini headless](https://geminicli.com/docs/cli/headless/), [policy engine](https://geminicli.com/docs/reference/policy-engine/) y [FAQ](https://geminicli.com/docs/resources/faq/). No cosecha tokens de usuario, credenciales de host, OAuth, suscripciones ni device-flow para prestar acceso a un tercero. La configuración/local profile pertenece al usuario; no copiar auth files; no depender de disponibilidad de suscripciones. No activar tests pagos automáticamente.

## 8. Contrato MCP
Servidor stdio local con SDK; [MCP tools (2025-11-25)](https://modelcontextprotocol.io/specification/2025-11-25/server/tools), [transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) y [cancellation](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/cancellation). Inicialización y versión negociadas por SDK; resource cleanup al cierre, stderr logs estructurados opcionales y stdout exclusivamente JSON-RPC. No server remoto/auth propio en esta fase.
Dos herramientas con los mismos argumentos: `task` (1–8.000 caracteres), `context` opcional (≤12.000) y `mode` (`debate` por defecto, o `subteams`). Tarea y contexto suman como máximo 32 KiB en UTF-8. Cada petición usa **una** de las dos; llamar a ambas paga dos veces.

**`deliberate`** devuelve JSON en texto con los seis campos históricos: `mode`, `recommended` (nombre visible), `converged`, `rounds` (número), `subteams` y `transcript`. Sin candidato devuelve un error con código y mensaje, nunca un ganador inventado. Conserva la compatibilidad; las razones y objeciones solo están en la v2.

**`deliberate_v2`** anuncia su `outputSchema` y devuelve el mismo objeto en `structuredContent` y como texto:

| Campo | Contenido |
|---|---|
| `schemaVersion`, `requestId` | `2` y un ID aleatorio por petición |
| `requestedMode`, `effectiveMode`, `fallbackReason` | Lo pedido, lo ocurrido y por qué no hubo división: `too_few_members`, `no_split_majority`, `invalid_team_count`, `undersized_team`, `conflicting_focus` o `conflicting_invites` |
| `coverage`, `decision`, `stopReason`, `converged` | Cuánto del equipo participó, qué se decidió y por qué se detuvo. `converged` equivale a `decision === "consensus"` |
| `recommendation` | `null` o `participantId`, `displayName`, `proposalId`, `proposal`, `rationale` y `confidence` (`quorum` o `provisional`) |
| `rounds` | `planned`, `run` y `global` |
| `ballots` | Por fase y ronda: censo (`eligible`), umbral y votos. Un voto por un plan lleva su `reason`; el de un equipo, `approvedBy` |
| `proposals` | Todos los planes, con autor, ronda y equipo, incluidos los sustituidos |
| `considerations` | Preguntas, objeciones, añadidos y avisos, con autor, fase, ronda, equipo y, si lo nombraron, el plan |
| `failures` | Integrante, fase, ronda, código y `status` HTTP cuando hubo respuesta |
| `budget` | Llamadas, tokens reservados, tokens informados por los proveedores, duración y concurrencia máxima. No es una factura |
| `subteams`, `trace`, `transcript`, `truncated`, `error` | Equipos y su estado, traza sin contenido, conversación acotada, aviso de recorte y error con código y mensaje |

Reglas:
- Todo PASS válido es `complete / none` sin error. Si fallan todos, es `failed / none` con `isError: true`. Una cobertura parcial con recomendación no es un error.
- El resultado completo cabe en 256 KiB, con sus dos copias. Si se pasa, se recortan en este orden: transcripción, detalle de la traza, texto de los planes, de las objeciones y de las razones, y por último la lista de planes. Siempre con `truncated: true`. Nunca se recortan la recomendación, el censo ni los votos; si aun así no cabe, es `RESPONSE_LIMIT`.
- Una cancelación del cliente no recibe una respuesta ficticia. El SDK puede rechazar argumentos inválidos antes de llegar a Conclave.
- Las anotaciones MCP no son permisos. La descripción avisa de que la tarea se envía a los modelos configurados y de que puede tener costo.
- Los cambios de la revisión 2 en la v2 son campos añadidos (`proposals`, `considerations`, `reason`, `approvedBy`, `status`) y dos valores nuevos de enumeraciones. El esquema es estricto: un cliente que lo haya copiado debe actualizar su copia; uno que lo lea de `tools/list` no tiene que hacer nada.

OpenCode referencia [MCP configuration pública](https://opencode.ai/docs/mcp-servers/), v2 mcp.servers y protocol legacy, Code Mode names normalizados; sessionID contextual no es una credencial. [model switch público](https://opencode.ai/docs/build/plugins/server#session) documenta ctx.session.switchModel para siguientes solicitudes; [models](https://opencode.ai/docs/models/) permite selección por CLI. No depender de event names internos. Conservación de v1 se limita a conexión hasta probar llamada completa, no prometer a futuro. Versiones host desconocidas fallan explícitamente como unsupported, no degradan a handshake.

## 9. Datos y estado
Estado efímero por request, roster snapshot inmutable al comenzar; separar `input`, `proposals`, `ballots`, `failures`, `events`, `outcome` de transcript humano. Identificadores y texto en structured objects, no parsear ad hoc el transcript para estado. Por defecto no almacenar tarea, historial, archivo, output ni credencial en disco. El host selecciona contexto y sesión; nueva petición independiente por defecto. El usuario puede exportar transcript por host. En futuro persistencia opt-in local versionada con TTL y borrado explícito, no condiciona v1. Config strict schema, tamaño máximo y lectura protegida, recarga entre solicitudes (snapshot no muta); no seguimiento automático del historial host. Todos los buffers, timeouts, sockets y subprocess se cierran ante completion/cancel/close. Crash no pretende restablecer consenso.

## 10. Seguridad
Modelo de amenazas: cliente o archivo de config comprometido, tarea y contexto sensibles, modelo/proveedor no confiable, respuesta inyectada, redireccionamiento, URL/DNS, proceso CLI/tool, stdout pollution, abuso de recursos, logs y supply chain.
- Trust boundaries: config local instalada por dueño es política; argumentos MCP, datos de repo y respuestas son **datos no confiables**. Prompt de sistema estático y mínimo + datos etiquetados/serializados en user message; no concatenar texto externo en system. Validar signals/Payloads, no evaluar comandos ni convertir recomendación a autoridad. Las citas de modelos nunca activan otro endpoint o tool.
- Solo remotes HTTPS configurados, HTTP loopback explícito; rechazar userinfo/query/fragment, redirects, destinos no permitidos; URLs no llegan de tarea/modelo. Validación de host/origen y TLS estándar; no ofrecer modo insecure. Controles DNS/IP: advertir y permitir conscientemente endpoints locales/privados, nunca resolver/solicitar metadata de cloud por argumentos. En endpoints locales o privados declarar riesgo de exfiltración; host elige datos compartidos.
- Las claves se nombran, no se escriben: el archivo del equipo con una clave literal se rechaza. Cada nombre está ligado a su origen (§7) y el permiso para otros orígenes, `CONCLAVE_SECRET_ORIGINS`, vive en el entorno de lanzamiento: cambiar el archivo no basta para llevarse una clave. No se leen archivos `.env`, ni se registran cuerpos, cabeceras o respuestas crudas. La primera configuración válida fija los orígenes que pueden recibir la tarea en ese proceso; añadir otro exige reiniciar. Los mensajes de error nombran el campo o el integrante, nunca la variable, el valor ni un campo desconocido. Redactar sanitizados e IDs no sensibles. No pasar entorno completo a CLIs ni al binario descargado. Exposición de task al conjunto seleccionado es explícita y visible.
- No ejecución/control de archivos del motor. Si adapter CLI se autoriza, binario y args fijos, spawn sin shell, cwd temporal vacío, sandbox y herramientas deny, entorno mínimo, sin ambient repo/MCP/hooks, output cap, kill árbol (POSIX grupo/Windows mecanismo adecuado); no activar por defecto. Si CLI no permite aislamiento verificable, queda deshabilitado. Nunca bypass sandbox.
- Version lock, hash de cada release oficial, pin acciones a SHA verificado cuando se consolide CI; permisos contents read, persist-credentials:false, separar GH_TOKEN de procesos, no secrets de release en job de PR, revisar advisories y SBOM. No ejecutar scripts desconocidos en tests. Node/npm advisories y licensing gate.
- Logs safe by default: códigos/contadores, no texto ni paths privados; debugging contenido requiere bandera explícita y local. Truncar control chars, evitar multiline injection en logging.
- Ningún test toca repos, modelos o claves reales salvo autorización separada. Artefactos sintéticos deben poder revisarse.

## 11. Fiabilidad y rendimiento
| Límite | Por defecto | Máximo |
|---|---|---|
| Integrantes / en paralelo | – / 4 | 8 / 8 |
| Rondas (con la extensión) / rondas globales / equipos | 3 / 2 / 3 | 4 / 4 / 4 |
| Llamadas por petición: debate / subequipos | 40 / 72 | 40 / 72 |
| `deadlineMs`, toda la petición | 150 s | 900 s |
| `providerTimeoutMs`, cada llamada | 40 % del plazo | 600 s |
| `maxOutputTokens`, por integrante y llamada | 8.192; 16.384 si declara razonamiento; 4.096 en archivos sin versión; nunca más de la mitad de `contextTokens` | 65.536 (mínimo 1.024) |
| `reservedTokens`, salida de toda la petición | sin tope propio: llamadas × `maxOutputTokens` | 4.718.592 |

Tamaños fijos: archivo de configuración 64 KiB; tarea y contexto 32 KiB; petición completa a un modelo 256 KiB o su ventana declarada; historial dentro de ella 32 KiB; respuesta HTTP 256 KiB contados mientras llega; texto de un integrante 8.000 caracteres; transcripción devuelta 24.000 bytes.

**El presupuesto debe cerrar.** El plan más grande que admite la configuración cabe siempre en el número de llamadas: con 8 integrantes, un debate de 4 rondas son 32 llamadas, y los subequipos, 8 de formación, 32 locales y 32 globales: 72. Sin `reservedTokens` tampoco hay un tope de tokens que lo corte antes. Si el operador lo fija, cada llamada recibe una parte igual de lo que queda según las llamadas que faltan, con un mínimo de 1.024 tokens; por debajo de eso una respuesta no podría contener un voto. Un tope explícito demasiado bajo termina el debate antes, con lo decidido hasta ahí y su causa.

**El tiempo también.** El plazo por llamada sigue al plazo total: un proveedor que no responde puede gastar dos rondas, no la petición entera. Para modelos que razonan conviene subir `deadlineMs` a 300 s o más, y el tiempo de espera del cliente MCP por encima de ese valor.

Las reservas se hacen por ronda antes de llamar, se comparten entre fases, equipos y reintentos, y no se devuelven: cancelar o agotar el tiempo no garantiza que el proveedor no haya cobrado. Ningún límite es una garantía de gasto. Un debate activo por proceso; el segundo recibe `BUSY`. Los plazos usan el reloj monotónico.

**Reintentos:** 0 por defecto y 1 como máximo, solo ante un fallo de red, 429 o 503, respetando `Retry-After` dentro del plazo. Consume llamada y reserva. Nunca se reintenta un error de autenticación, de formato o una respuesta cortada.

**Cancelación:** combina la señal del cliente, el plazo y el cierre del proceso, y rige desde antes de leer la configuración. Los adaptadores deben terminar; el turno no se libera hasta que lo hacen, para no pagar dos debates a la vez.

## 12. Compatibilidad multiplataforma
Node 24, npm lock, TypeScript strict. No asumir Bun o paths POSIX fuera de tests Linux. Usar fileURLToPath/path.resolve, argv en arrays, encoding UTF-8, spawn con windowsHide, independencia de shell. Config absolute con ejemplo Windows (rutas escapadas JSON, variables), macOS y Linux; soportar espacios, acentos y directorio Unicode; error por path inexistente. Node TS stripping requiere Node≥24 fijado en CI; distribución futura compilada de JS ESM si reduce fricción, runtime exports y entrypoint binary declarados solo tras verificación de tarball. Core funciona en Node sin host; host CLI installation per official assets, seleccionar plataforma y arch a partir de metadata publicada (Linux x64, macOS arm64/x64, Windows x64 según disponibles). Fixture stdio se probará en matrix ubuntu/macos/windows; verificar cada binario en cada plataforma o marcar no verificado, jamás sustituir emulación por prueba nativa. Resource cleanup/cancellation difiere POSIX/Windows, test local por caso. Mantener plataforma beta hasta que se ejecute integración completa, no prometer simplemente por TypeScript portable.

## 13. Estrategia de pruebas y evidencia
| ID | Tipo y escenario | Aceptación |
|---|---|---|
| T01 | Lector único: bloque de código, negritas, dos puntos, JSON en varias líneas; dos directivas, texto posterior, JSON roto, IDs ajenos o parecidos, tamaños | acepta la misma directiva en cualquier formato habitual; una sola por integrante y ronda; `GPT` no es `GPT Pro`; ante la duda no hay voto |
| T02 | Recuento: autor caído, autor que no confirma o que retira su plan, apoyos repetidos entre rondas, todo PASS, equipo de 2, última ronda cortada o con todos caídos | no hay consenso sin el LEAD del autor; se conserva el plan con más respaldo como provisional; `null` si no hubo planes |
| T03 | Permutación de latencias/orden de llegada, tie estable, roster duplicado | resultado idéntico para mismos inputs/IDs, config duplicada rechazada |
| T04 | Equipos de 2 a 8 integrantes: divisiones iguales con otros nombres, sin asignar, solapadas, empates y menos de 4; síntesis leída por todos, autor en contra, minoría en contra, BROADCAST, fallo global | nadie en dos equipos; causa de retorno al debate; ratifican el autor y la mayoría de cada equipo sobre el texto exacto; ninguna recomendación global falsa |
| T05 | truncación de señal 117/24, body enorme chunked, config enorme, UTF8, bytes no válidos | no desborda límites, no parsear señal truncada como voto, abort y error |
| T06 | bounded concurrency, budgets shared, retries, deadline desde inicio, mid-run cancel, transport disconnect, provider stall, busy-release & next call | no llamadas tras stop; ≤max concurrently; no leaks; nuevo debate solo tras cleanup |
| T07 | Servidor HTTP local con la forma de cada proveedor, **incluidas respuestas con razonamiento**, `tool_calls` vacío, corte por tope y negativa; `tokenParameter`, redirecciones, 401/429/500, cuerpo roto o vacío, uso | el razonamiento no invalida el voto; código correcto; ninguna clave a otro origen; sin reintento por defecto |
| T08 | protocolo real MCP stdio client SDK y raw fixture validation, legacy consumer text, v2 structured, null y partial/error | ambos formatos concordantes, outputSchema real, initialize/close/cancel, stdout solo protocolo |
| T09 | fixtures históricas sanitized, LEAD/SUPPORT/ALIGN/BUILD/CHALLENGE/SYNTHESIZE/EXTEND/BREAK/invite/BROADCAST/PASS | preservar intenciones legítimas; divergencias de bugs documentadas, no regresión a comportamiento inseguro |
| T10 | Linux CLI exact version pinned 2.6.4, 2.6.7, latest verified; host/controller loopback | invoke `tools.conclave.deliberate`, exactly two calls por model(2 participantes), parse JSON con ID, outcome, proposal y host receives result; no real provider |
| T11 | v1 legacy host, unknown major, macOS/Windows same stdio/official CLI where available | handshake etiquetado solo como handshake; unknown aborts; full status solamente si se recibe decisión verificada |
| T12 | supply-chain: resolver latest, asset digest verified, CI environment clean, no token leakage, invalid digest | no ejecutar artefacto de hash incorrecto ni heredarlo con credenciales |
| T13 | clean export, npm pack dry-run y tarball local privado, docs examples, runtime entrypoint from unrelated cwd paths | reproducibilidad package y no root legacy assets/deps in tarball |
| T14 | CLI adapter fixture executable (no tools), invalid JSONL, long stderr, cancelled process tree/orphan; terminal permissions & env | spawn argv no shell, no credentials/environment leakage, kill tree y explicit unsupported path |
| T15 | host adapter fake map/actual authorized local public plugin, unknown map, permission denied, no consent, unsupported host, canceled, next-request | ningún switch automático por texto; si habilitado mapping exacto y próxima solicitud; no tool permission changes |
| T16 | **Modelos reales**, con las claves del operador y su permiso de gasto: `npm run live:check -- --spend`, y otra vez con `--subteams` y al menos 4 integrantes. Equipo de dos o más proveedores, con al menos un modelo que razone | todos los integrantes responden en todas las rondas, sin `INVALID_SIGNAL` ni `PROVIDER_TRUNCATED`; hay recomendación con su justificación; en subequipos se forma la división o consta por qué no. Se registran modelo, fecha, llamadas, tokens y duración. **Pendiente** |
| T17 | Prompts: los ejemplos de cada fase pasan por el lector real de esa fase; nada de la tarea ni de otros integrantes llega al mensaje de sistema; tamaño máximo | instrucciones y código no se separan; los planes y la síntesis llegan enteros o el turno falla |
| T18 | Presupuesto: el plan máximo de cada modo cabe en llamadas y tokens; reparto con tope explícito; tope insuficiente | un debate permitido por la configuración no se corta por el presupuesto por defecto; con tope, resultado provisional y causa |

**Regla para los simuladores.** Un participante simulado que responde exactamente lo que el motor espera prueba el recuento, no el sistema. Toda función que dependa de cómo contesta un modelo necesita además casos con el formato documentado de cada proveedor y con respuestas imperfectas. Una prueba verde con simuladores no se presenta como evidencia sobre modelos reales.

**Puerta de cada cambio**, desde `conclave-mcp/`: `npm ci --ignore-scripts`, `npm run lint`, `npm run check`, `npm test` y `npm run pack:check`. Las pruebas ejecutan el algoritmo real y sustituyen solo lo externo. El ensayo con el binario de OpenCode y las tres plataformas se ejecutan en CI. T16 nunca corre en CI ni sin `--spend`.

## 14. Observabilidad
- **Por petición:** la v2 devuelve `trace`, `failures` y `budget`: fases, rondas, integrantes, intentos, códigos, estado HTTP, duración y contadores. Nunca incluyen la tarea, los prompts, las respuestas ni los errores crudos de un proveedor.
- **Durante la petición:** avisos de progreso MCP por ronda, solo si el cliente envía `progressToken`.
- **stderr:** únicamente avisos fijos con código al leer una configuración antigua. stdout es exclusivo de MCP.
- **No existe** telemetría remota, un sistema de niveles de registro ni exportación de métricas. Si se añade algún día, será local, optativo y sin contenido.
- La recomendación, los planes y la transcripción sí son texto de los modelos: que no haya telemetría no los vuelve públicos.

## 15. Dependencias, paquetes, versiones
Mantener MIT y créditos/avisos de licencia de componentes derivados, no confundir identidad Git con licencia. Lockfile npm independiente, Node24 pin en CI y engines; SDK MCP y Zod directos, typescript/types Node dev; sin provider SDK por default (fetch simple por protocolos públicos). Agregar dependencia solo ADR de coste/beneficio, lock y licencia, advisory check, reproducibilidad. Engine port público con versioned export cuando contrato estable; no publish package hasta aprobar publishing owner/package name. `private:true` inicialmente y npm pack local como test. Mantener conventional commits, semver y changelog con schema changes; v0 permite cambios breaking documentados, contract v1 legacy se mantiene/testea y v2 nuevo. Separar lifecycle/serverVersion de tool schema version y host compatibility matrix. Fuente oficial de releases upstream, assets verificados por digest; no redistribuir CLI. Actualización de dependencia con tests y rollback al tag probado. Definir baseline de Node 24 y host verificados, no un rango semver universal hasta evidencia. Subpaquetes solo si engine/transport/host plugin necesitan release cycles distintos; evitar monorepo dentro del monorepo.

## 16. Migración y compatibilidad
Orden y dependencias normativos son los de la tabla §18 (M0–M9). Cada paso mantiene foco y tests; M2 corrige decisión plana, M3 aplica mismo reductor a equipos, M4 preserva límites y seguridad, M5 introduce contrato v2 opt-in sin ruptura de formato normal legacy. No esperar a M7 para corregir equipos.
Config legado `{members:[{id,name,model,endpoint,tokenParameter?,apiKeyEnv?}],rounds?,maxSubTeams?}` migra en memoria a adapter openai-compatible; legacy campos desconocidos que antes se ignoraban: warning seguro en legacy, strict reject en configVersion 2. Duplicados detectados (ID siempre único; label repetido permitido solo si ID y display disambiguation inequívocos) sin reajustar roles. Copia local example, nunca escribir sobre el config del usuario; crear backup explícito fuera de repo si el usuario realiza migración. **De la revisión 1 a la 2:** ningún archivo de equipo válido deja de serlo por los límites nuevos, porque todos son más amplios. Cambian los valores por defecto (§11): un debate puede usar más tokens de salida que antes. Quien necesite un techo debe fijar `policy.reservedTokens` o `maxOutputTokens`. Una clave con nombre propio que apunte a un origen no oficial necesita `CONCLAVE_SECRET_ORIGINS`. Existing server command `node src/server.ts` y MCP tool name `deliberate` mantenidos; legacy text en formato exacto previo y classified error si no hay candidato; herramienta opt-in `deliberate_v2` estructurada y fixtures. No llamar ambas herramientas para una misma petición (duplicaría presupuesto). README root añade banner/links para no mezclar tutorial original; preservar historical docs y main. Sin migración de base de datos porque port no persiste. Rollback: volver al release/commit verified, usar config legacy export local y no reescribir historia. Si nuevo host falla, conservar último binario compatible con fixtures; actualizar adaptador aislado, no fork.

## 17. CI/CD y release
_Registro del plan de la revisión 1. C6 y AC11 son reglas de proceso del repositorio, no parte del diseño del paquete._

Actual workflow `.github/workflows/conclave-mcp-compat.yml`: push/PR filtrado por paquete y workflow; 3 Linux jobs (v1 handshake, v2.6.4, latest candidate) con Node24; schedule y dispatch en rama no-default **no operativos autónomamente** (GitHub [workflow syntax/events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)). Defaults legacy publish.yml se activa solo main/path histórico o PR main, otras automatizaciones heredadas tienen triggers dev/production/tags; no PR contra main, no tag, no publishing. SDD/engine work branch no altera main. Validación de docs en rama de trabajo local aunque docs path no dispara CI actual.
Objetivo:
- C1 pipeline branch package-only: checkout persist creds false, read-only permissions, pinned actions, npm ci lock, lint/types/tests en matrix 3 SO; no vendor secrets. Reportes test names y versions.
- C2 compatibility Linux v2 baseline + latest resolved official once; candidate matrix if new version; separate metadata GH_TOKEN job/step from execution with clean env; verify posted digest and exact CLI version. Pin archive/version for reruns; fail unsupported/format/digest missing safe. Full end-to-end parsed v2 output, v1 labeled partial coverage unless full. Additional platforms as assets available and verified.
- C3 candidate release smoke CLI accepts local executable for commit builds; published upstream release preferred, if exact upstream SHA artifact unavailable report not exercised. Never build untrusted upstream inside repo or grant secrets. Per-push coverage of upstream requires artifact access or independently compiled SHA after review; release compatibility not identical to every upstream push.
- C4 schedule: main immutable now; keep on-push checks in work branch. Manual CI via commit push, local runs, or future external read-only monitor. Weekly GitHub cron/default-branch workflow only after owner explicitly approves that change; document rather than claim active.
- C5 official release of Conclave not part of work branch. Candidate tagged/published only owner approval, after tests, SBOM, supported host matrix, docs/changelog, reproducible npm pack. Real provider tests isolated protected manual with explicit budget; no paid default CI. Release gate fails if any required test fails.
- C6 Identity and stability: initialize local Git from exact tip, config local name/email as owner asked; auth verify `gh auth status` and `gh api user --jq .login` separately without exposing token; stage exact files, git diff --cached, check branch + HEAD and commit metadata via show/log, no Co-authored-by; non-force push dedicated ref, git ls-remote verify remote SHA and main unchanged. Never create API commit instead, never rewrite old commits. Credential authorization absent is operational blocker, not license to bypass. No combining unrelated milestones.

## 18. Implementation roadmap
_Registro del plan de la revisión 1 (M0–M9, terminado). La revisión 2 se entregó en los commits que lista el [informe de verificación](modernization-verification.md)._

Cada fila requiere objetivo, dependencias, cambios, tests/AC, riesgos, commit esperado. No ejecutar source hasta revisión de SDD sin decisión esencial y con mecanismo de push permitido. La planificación no equivale a commits hechos.
| Milestone | Scope/archivos y dependencia | Pruebas y aceptación | Riesgo / mitigación | Commit esperado |
|---|---|---|---|---|
| M0 Auditoría + SDD | docs/SDD.md, informe; base bcef751 | enlaces/ref/IDs verificables, 21 secciones, revisión crítica, baseline 5 pass, auth status | no cambiar fuente; stop operational si no auth/push | docs: establish Conclave software design document |
| M1 Characterization | test/fixtures históricos/parsers y smoke control; docs tests; M0 | T01–T05,T09 capture regressions con expected-failure explícito solo characterization, tests verdes no fingir fixed | fixture que duplica bug; confirmar fuente real | test: characterize deliberation and protocol regressions |
| M2 Typed decisions | domain, ports, engine regular, result; M1 | T01–T03,T09; exact-ID, unique votes, coverage/decision split, canonical proposal, no synthetic winner; legacy normal case | change scoring behavior; ADR + migration | fix: enforce eligible consensus and typed outcomes |
| M3 Breaking Teams | engine/subteams y shared decision reducer; M2 | T04,T09: union memberships, fallback explicit, global quorum/no errors as votes, equipo event scope | behavior drift; compare historical intent fixtures | fix: make subteam coordination deterministic |
| M4 Policy & resilience | domain policy, bounded scheduler/abort, config loader, prompts, HTTP adapter & events; M2,M3 | T05–T07,T06: strict budgets/deadline/cancel/cleanup, injection-safe roles, errors typed | memory/doS/retry billing; caps and no default retry | refactor: bound provider work and isolate untrusted context |
| M5 Contract | transport MCP, schema v2/legacy projection; M4 | T08,T10: structured result and same normal legacy fields, absent winner not fabricated, exact host result | unknown clients; explicit compatibility gate | feat: version the MCP deliberation result |
| M6 Provider architecture | config profiles/ports & adapters openai-compatible + Anthropic/Gemini API; M4,M5 | T07,T16 (opt-in only), actual local HTTP contracts incl invalid role/response; capability metadata | vendor differences; no claim live without consent | refactor: add explicit provider adapter profiles |
| M7 Host integration / optional capabilities | examples/server host opt-in public plugin, metadata prompts; M5,M6 | T15, T10; public API exact release, denied permissions, optional disabled path & fallback; no same-turn auto | host APIs change, disable on unsupported; optional CLI bridges only separate gate T14 | feat: expose optional public host handoff |
| M8 Portable distribution and CI | package docs, README routing, tests, workflow, lint/format gates; M5–M7 | T10–T13 multiOS + digest and exact candidate; artifacts safe, no main changes | inherited workflows/secrets; filtered branch jobs | ci: verify portable MCP and upstream compatibility |
| M9 Release candidate closeout | README, changelog, SDD evidence/traceability, compatibility report | all acceptance criteria evidence, SHA audit, risks and unverified items transparent | avoid publishing authority; no public release absent explicit approval | docs: record modernization verification and limitations |

M6 can split provider-by-provider commits when each independently verified; M7 optional CLI spikes separate if vendor/permission gate actually satisfied, not required for declared core. All milestone commits after passing applicable tests, reviewing diff, verify identity, non-force push, remote verification before next. Do not turn planned unverified external claims into completion. At design time the credential issue in §19 blocked implementation/push, not the audit. It was resolved before implementation.

## 19. Riesgos y evaluación de bloqueadores

**Actualización M9:** B1 se resolvió mediante el cliente Git local autenticado como `adndvlp`. Se confirmó la publicación en la rama dedicada. La tabla y la decisión siguientes se conservan como registro de la evaluación inicial; no se requiere volver a autenticar para completar ese hito.
| Clasificación | Hallazgo | Tratamiento |
|---|---|---|
| B1: BLOCKER operativo en M0 (resuelto) | En la auditoría inicial no se había verificado la identidad del cliente Git local de envío; la política exige commit y push Git local, no un conector API alternativo | Completar SDD y revisión; verificar identidad en commit local, no intentar push no autenticado. Alternativas: autenticar gh como adndvlp en entorno local (recomendado) o usar computadora/checkout aprobado donde gh ya esté autenticado, trasladando patch local. No usar token en chat ni API de commits. Sin esto no se puede completar M0 remotamente ni empezar los milestones que dependen del push. |
| WARNING | F01–F09 semántica, seguridad, CI y error handling | M1–M8 y casos de regresión; no requiere decisión product owner para corregir bug |
| WARNING | Quorum no demuestra calidad ni corrección; deliberación puede subir coste | resultados honestos; budget, opt-in real provider, evaluación experimental separada |
| WARNING | Integración pública cambia/host desconocido, CI schedule inactivo | adapter separado y exact-version gate, rollback; main no alterado |
| WARNING | Riesgo de release histórica y scripts de infraestructura | no PR/main/releases, package-only tests/profiles, docs routing |
| WARNING | Los bridges CLI/planes no equivalen a permisos ni suscripción disponible | direct API y bridges deshabilitados hasta aislamiento y auth; no obligación de paridad histórica |
| INFORMATIONAL | cross-platform y real-provider no medidos hoy | gates T11/T16, documentar limitaciones, no inventar prueba |

**Decisión pendiente en M0, resuelta antes de la implementación:** cómo autenticar Git local como adndvlp para publicar M0 y sucesivos commits. Alternativa API no cumple la instrucción; no la usar. No hay decisión arquitectónica esencial sin resolver bajo alcance advisory-only y CLI opt-in/diferido; si el dueño exige ejecutar automáticamente en el mismo turno o paridad de suscripciones, eso sería cambio esencial de alcance, requiere nueva decisión antes de activar comportamientos. No detener diseño por bibliotecas ordinarias, y no confundir un warning con blocker. STOP fuente de aplicación mientras exista B1 operativo; la auditoría/documentación puede finalizar.

## 20. Architectural Decision Records
| ADR | Decisión | Alternativas descartadas / consecuencias |
|---|---|---|
| ADR-01 | Núcleo puro + ports/adapters, host externo | fork/rebase o imports SDK interno: conflictos, rechazar |
| ADR-02 | MCP stdio y output versionado con text compatibility | custom HTTP/CLI fork: auth y coupling innecesarios |
| ADR-03 | ID inmutable, propuestas/votos exactos, resultado sin consenso explícito | repetir score legacy como consenso: bugs; score puede quedar como ranking informativo de evidencia |
| ADR-04 | Advisory-only por defecto, handoff host opt-in next-turn | tool ejecuta directamente: vulnera permisos y separación; public hook controlado posible |
| ADR-05 | Direct adapters explícitos, no reutilizar suscripciones/tokens, CLI experimental deshabilitado | process shell con credenciales ambiente: no isolation ni garantía comercial |
| ADR-06 | Ephemeral request y explicit context; no persistence default | almacenar transcripts/sesiones por defecto: privacy y lifecycle burden |
| ADR-07 | Límites en bytes, cancelación, presupuesto compartido y sin reintentos por defecto. **Revisada por ADR-15 y ADR-16:** cerrar ante la duda se aplica a votos y permisos, no a tirar trabajo ya decidido | truncar postparse o fallback implícito: memoria/coste/consenso engañoso |
| ADR-08 | Lock Node24/npm y un paquete con módulos | depender de monorepo Bun o fragmentar prematuramente |
| ADR-09 | Test host binary exact/digest + no secrets; unsupported host falla | handshake universal: falsos verdes |
| ADR-10 | Mantener main y legacy, no releases; working branch con checkpoint incremental | borrar/rebase/publish: scope y reversibilidad |
| ADR-11 | Separar cobertura de decisión. El consenso exige, en una misma ronda, el LEAD del autor, un apoyo externo y la mayoría fija. **Corregida en la revisión 2:** el código permitía ganar sin el autor | contar autoapoyos, repeticiones o errores; permitir mayoría sin el autor: aprueba planes que su autor ya descartó; exigir unanimidad: un solo integrante bloquea |
| ADR-12 | Traza acotada dentro de la respuesta v2, sin contenido ni telemetría | registro configurable propio: no lo ha pedido nadie; texto crudo en stderr/stdout: filtra datos |
| ADR-13 | No prometer quality gain, validar funcionamiento técnico y métricas observables | confundir debates simulados con evidencia científica |
| ADR-14 | El razonamiento cuenta en el tope de cada integrante, se ignora al leer y nunca se comparte | rechazarlo: descarta a la mayoría de los modelos actuales; desactivarlo: muchos no lo permiten; compartirlo: gasta contexto y revela texto no destinado a otros |
| ADR-15 | Sin tope de tokens propio por defecto; los límites efectivos son llamadas, tope por integrante y plazo. Un tope explícito se reparte | valor fijo bajo: corta debates válidos sin que el operador lo sepa; valor calculado por precio: Conclave no conoce precios |
| ADR-16 | Conservar la mejor recomendación entre rondas, siempre como provisional si no hubo consenso en su ronda | borrarla ante un fallo posterior: pierde trabajo pagado; sumar votos de varias rondas: inventa mayorías |
| ADR-17 | Un lector tolerante con el formato y estricto con el contenido, compartido por todas las fases | salida estructurada de cada proveedor: no existe igual en todos ni en servidores locales; interpretar prosa: adivina votos |
| ADR-18 | Formación por divisiones completas, comparadas por quién va con quién | exigir el mismo foco textual: casi nunca coincide a ciegas; una ronda extra para negociar equipos: más costo sin necesidad demostrada; repartir al azar: ignora la tarea |
| ADR-19 | Todos los integrantes ratifican la síntesis; cada equipo cuenta como un voto y necesita al autor de su plan | un delegado por equipo: ahorra llamadas, pero nadie más ve el resultado combinado; veto individual: un integrante bloquea a todos |
| ADR-20 | La síntesis se arma sin llamar a otro modelo y no afirma que las partes encajen; eso lo juzga la ratificación | síntesis generativa: añade costo y un texto que nadie propuso |
| ADR-21 | Los errores dicen qué campo o integrante falla y por qué, con textos fijos | código mudo: no se puede corregir; pasar el texto del proveedor: puede contener datos o claves |
| ADR-22 | El permiso para enviar una clave a otro origen se da en el entorno de lanzamiento | darlo en el archivo del equipo: quien edite el archivo se lleva la clave |

## 21. Criterios de aceptación y trazabilidad
| AC | Evidencia necesaria | Estado (revisión 2) |
|---|---|---|
| AC1 G1/G5: independencia de OpenCode | análisis de imports e instalación limpia | cumplido |
| AC2 FR01–FR05: decisión válida | T01–T03, T17, T18 | cumplido con participantes simulados |
| AC3 FR06–FR07: equipos y capacidades | T04, T09 | cumplido con participantes simulados |
| AC4 FR08: el host decide | T15; asesoría por defecto | cumplido con OpenCode 2.6.7 en Linux; otras versiones, selección manual |
| AC5 FR09–FR10: seguridad y fiabilidad | T05–T08: límites, cancelación, errores útiles y sin datos privados | cumplido |
| AC6 Proveedores | T07 con las formas documentadas **y T16 con modelos reales** | **parcial: T16 pendiente** |
| AC7 MCP | T08, T10: ambas herramientas y esquema de salida | cumplido |
| AC8 Multiplataforma y paquete | T11, T13 en Linux, macOS y Windows | cumplido en CI |
| AC9 Candidatos de OpenCode | T10, T12: versión y huella exactas | cumplido en CI para las versiones ensayadas |
| AC10 Documentación | ejemplos y contrato coinciden con el código | cumplido |
| AC11 Proceso Git | cada commit con autor y committer `adndvlp`, sin otros participantes; `main` sin cambios | cumplido |
| AC12 Informe | requisitos, evidencia, commits y lo no probado | cumplido |

**Regla de cierre.** La revisión 1 permitía dar el éxito por completo dejando la prueba con modelos reales «fuera de alcance». Se elimina esa salida: que falten claves o permiso de gasto explica por qué T16 no se ha hecho, pero no lo da por cumplido. Hasta entonces, el estado correcto es «implementado y probado con simuladores; sin probar con modelos reales». T16 no autoriza a gastar: lo ejecuta el operador o alguien con su permiso expreso.

T16 mide si el sistema funciona, no si varios modelos escriben mejores planes que uno. Esa hipótesis sigue abierta y necesita un experimento aparte (ADR-13).

### Anexo A. Fuentes primarias y auditoría reproducible
- [Baselines bcef751](https://github.com/adndvlp/conclave/tree/bcef7517b29549169dc091a3b9ee4e97d5d509a1), [legacy d6a10b7](https://github.com/adndvlp/conclave/tree/d6a10b719d5fd5be8888fcfece06dc957417ffba), [docs index](https://github.com/adndvlp/conclave/blob/d6a10b719d5fd5be8888fcfece06dc957417ffba/docs/index.md), [engine](https://github.com/adndvlp/conclave/blob/bcef7517b29549169dc091a3b9ee4e97d5d509a1/conclave-mcp/src/debate.ts), [server](https://github.com/adndvlp/conclave/blob/bcef7517b29549169dc091a3b9ee4e97d5d509a1/conclave-mcp/src/server.ts), [test](https://github.com/adndvlp/conclave/blob/bcef7517b29549169dc091a3b9ee4e97d5d509a1/conclave-mcp/test/opencode-smoke.mjs).
- Git histórico observado por auditor: 1afdd3232724 introducción del team, 6e15163c06f3 participantes CLI, 936877f55ba4/08721ca33988 iteraciones CLI, 08737a7d825c errores/tests. `.conclave/specs/cli-bridging.md` propuso procesos persistentes, código ejecutaba por llamada; `.conclave/specs/breaking-teams.md` y docs/07 narran locks/conflict-free, processor.ts:65–72,107–125,133–150,846–858 solo contrasta edits reportados después y check sin detector da pass. docs/06:238–250 describe ranking, branch split retorna input order (legacy debate.ts:774–780, port:711–718). No restaurar estos comportamientos como garantía. El test histórico `debate-errors.test.ts` 8 casos de categorías de errores, no integración real CLI ni corrección de consenso.
- [CI 2.6.4](https://github.com/adndvlp/conclave/actions/runs/50474229261), [OpenCode 2.6.7](https://github.com/anomalyco/opencode/releases/tag/v2.6.7), [MCP spec](https://modelcontextprotocol.io/specification/2025-11-25), enlaces provider de §7 y OpenCode de §8. Verificar versiones exactas de fuentes y actualizaciones en milestone correspondiente.
- Auditoría independiente en tres líneas de trabajo: histórico, engine y documentación de interoperabilidad; ninguna modificó repos ni usó claves reales. Auditor motor reprodujo ocho casos sintéticos contra fuentes exactas. Revisor no debe considerar la lista de pruebas propuesta como pruebas ejecutadas.
- Estado en la auditoría inicial: working tree de base limpio antes de escribir SDD, remotes/refs verificados, identidad observada del commit base y reglas públicas; cliente Git de envío pendiente de verificación. Se ejecutaron npm ci con scripts deshabilitados, check y test 5/5 en Linux, repetición de fallos en fixtures. No se auditó línea por línea todo upstream ni se ejecutaron builds históricos, ni se ha probado un proveedor real, un CLI comercial o un SO distinto.

### Anexo B. Revisión adversarial del diseño (revisión 1)
_Los hallazgos posteriores, que esta revisión no detectó, están en la sección 1.1._

Revisión independiente posterior a la redacción confirmó 21/21 secciones y detectó inconsistencias en negociación de versión de aplicación, proyección de rounds/error legacy, numeración de hitos, asignación de proposalId, ratificaciones de ronda local y global, presupuesto y pruebas multiplataforma. Correcciones incorporadas en §§5–8,11–12,16,18–19: herramientas separadas deliberate / deliberate_v2; denominador fijo y quorum mínimo; proposalId asignado por servidor/snapshot; consenso global condicionado por equipos no bloqueados; cobertura y decisión independientes; créditos no reembolsados; tiempos monotónicos; Windows/macOS como gates futuros. Los hallazgos no requieren decidir producto adicional, y B1 era en ese momento el único impedimento operativo conocido para ejecutar el plan; ya está resuelto (§19). El documento no autoriza cambios a main ni consumo real de APIs.
