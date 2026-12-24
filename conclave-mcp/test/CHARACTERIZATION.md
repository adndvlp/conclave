# M1: evidencia reproducible del motor anterior

Baseline: `bcef7517b29549169dc091a3b9ee4e97d5d509a1`. Con Node 24 en
`conclave-mcp/`: `npm ci`, `npm run check`, `npm test`. Para aislar esta
matriz: `node --test test/characterization.test.mjs`. Las entradas en
`test/fixtures/ballots.mjs` son trazas sintéticas, no muestras de usuarios.
La respuesta final de cada guion se repite; `null` simula indisponibilidad.

**KEEP** conserva intenciones legítimas. **BASELINE BUG** es una observación
ejecutable del defecto, no una prueba de corrección ni un test saltado. Un
cambio correcto rompe primero esa expectativa. En el hito indicado, conservar
la entrada, sustituir la aserción por el resultado de diseño y quitar la
etiqueta. Revisar el fallo antes de actualizar la prueba, no regenerar snapshots.

| Hito | Entrada y resultado que debe sustituir al baseline |
|---|---|
| M2 / T01–03 | Los autovotos y votos reiterados por el mismo actor no son quorum. Un candidato no elegible no convierte a otro en ganador. Un ID se resuelve exactamente; el nombre legado «GPT Pro» no es «GPT». Abstención completa: sin candidato. Empates: sin consenso y decisión documentada, estable por ID y no por orden de configuración. |
| M3 / T04 | Sin suficientes PASS globales válidos no hay acuerdo global; errores/señales inválidas no son abstenciones. Ningún líder siempre indisponible puede recomendarse. La formación y aprobación legítimas de dos equipos deben conservarse. |
| M4 / T05 | El límite final aplica incluso con una sola línea larga. No interpretar como voto una señal truncada. Las pruebas de byte budgeting en streaming/configuración, UTF-8 y cancelación a mitad de transporte pertenecen a M4. |
| M2/M3 / T09 | La gramática histórica conserva sus fases y señales válidas. El formato interno del parser puede evolucionar: migrar el adaptador de pruebas, conservando el significado de cada entrada. |

`integration.test.mjs` conserva además extensión por mayoría, cancelación previa
y control positivo del cliente MCP real sobre stdio contra HTTP local: tarea →
dos respuestas por participante → recomendación de Alpha. El smoke de
`opencode-smoke.mjs` requiere un binario explícito: v1 verifica solo conexión;
v2 recorre el host. No interpretar esta matriz como prueba con modelos de pago,
Windows/macOS o certificación de versiones futuras de OpenCode.

## Después de M2

Las entradas históricas de M2 se conservan; sus pruebas ahora afirman el
comportamiento corregido. `test/decisions.test.mjs` cubre propuestas reales,
snapshot inmutable, votos duplicados/propios/no visibles, cobertura parcial y
casos donde falla el proponente. El umbral es `floor(N/2)+1` por ronda sobre el
censo fijo, no sobre la cantidad de respuestas. En un dúo son imprescindibles
la ratificación propia y un respaldo externo; con tres o más, una mayoría
externa puede ratificar sin voto propio si el proponente respondió válidamente
en esa ronda. Los votos cuentan solo para una propuesta identificada, nunca
para texto nuevo que no estaba visible al emitirlos. Los empates son
provisionales y se desempatan por ID. `deliberate` mantiene sus seis campos
legados en el caso normal; sin candidato devuelve un error JSON con código,
nunca un nombre inventado. La subcoalición formada sigue con semántica histórica
hasta M3; la compresión de contexto mantiene una prueba de defecto hasta M4.

## Después de M3

La formación requiere mayoría estricta de BREAK sobre el censo original;
la prueba de cuatro miembros conserva dos equipos invitados con una tercera
solicitud explícita de división. Las invitaciones usan IDs exactos, no nombres
parciales. Las elecciones locales utilizan el reductor de M2. Un PASS global
genérico no aprueba nada. La aprobación del representante cita la síntesis
mostrada (ronda y huella del contenido) y confirma la aprobación del equipo.
Un BROADCAST plantea una cuestión para el snapshot siguiente. El censo
global no pierde equipos bloqueados. Estos casos, la procedencia de mensajes
y el progreso por equipo se ejercitan en `subteams.test.mjs`; el fallback
plano devuelve una causa y conserva el acta de formación. M4 conserva el
límite de contexto pendiente.

## Después de M4

La traza histórica de 117 caracteres ahora cabe incluso en 24 **bytes**, marca
incluida. `policy.test.mjs` comprueba extremos UTF-8, un voto que no puede
contar si la ronda queda sin presupuesto, límites compartidos entre formación,
fallback, equipos locales y síntesis, y el ciclo de un intento transitorio.
`config-policy.test.mjs`, `adapter-http.test.mjs` y `lifecycle.test.mjs`
ejercitan los bordes reales (archivo, HTTP local y stdio). No hay credenciales,
modelos externos ni medición de coste real en esas pruebas.

El planificador reserva por lote antes de iniciar proveedores: primero el actor
con menos reservas y, a igualdad, ID estable. Los reintentos autorizados forman
un segundo lote tras el cierre del primero; también consumen llamadas y crédito.
Se reservan hasta 1.024 tokens por turno plano/local, 384 en formación y 512
en síntesis. Una reserva no se devuelve aunque se aborte antes del envío o
el proveedor observe menos tokens. El resumen distingue reservas e intentos
que sí comenzaron. Si un lote queda incompleto por presupuesto se conserva la
evidencia, pero no se certifica una mayoría. Un ciclo final parcial de equipos
no reutiliza el candidato de un ciclo anterior.

El servidor espera que sus adaptadores terminen al cancelar: no libera el
turno por una simple carrera con un temporizador mientras continúe el trabajo.
Un adaptador personalizado que ignore el aborto no puede garantizar el cierre;
no es un adaptador admisible. Los eventos de diagnóstico son opcionales, locales
y sin contenido; la tarea/contexto solo se suministran como datos en un mensaje
de usuario. El tamaño real de entrada, contexto, respuesta, transcript y JSON
serializado se controla por separado. En M4 no cambia el contrato normal de
seis campos ni se incorpora un nuevo proveedor.

## Después de la revisión 2

Varias reglas descritas arriba cambiaron. Las trazas históricas se conservan;
las aserciones afirman el comportamiento actual:

- **Consenso:** ya no basta una mayoría externa. El autor debe confirmar su plan
  con LEAD en la misma ronda, también con tres o más integrantes. Si no lo hace,
  el plan queda como recomendación provisional. Si lo objeta, queda al final.
- **Rondas fallidas:** una ronda posterior vacía, caída o cortada por tiempo o
  presupuesto ya no borra la recomendación anterior. No certifica mayorías nuevas.
- **Lectura de votos:** `parseSignal` y `buildThreadForModel` ya no existen. Todas
  las fases usan `src/domain/signal.ts`, y las trazas pasan por `runDebate` y
  `runBreakingTeams`. `signals.test.mjs` cubre los formatos aceptados y rechazados.
- **Formación:** cada integrante propone la división completa con SPLIT; BREAK se
  conserva. Con menos de cuatro integrantes se debate sin gastar una ronda.
- **Ratificación global:** votan todos los integrantes, no un representante. Un
  equipo cuenta si aprueban el autor de su plan y la mayoría de sus miembros.
- **Tokens:** ya no hay reservas fijas de 1.024, 384 y 512. Cada llamada usa el
  tope del integrante, o una parte del tope explícito de la petición.
