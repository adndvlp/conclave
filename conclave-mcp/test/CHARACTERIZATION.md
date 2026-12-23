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
