# Entrega opcional al host: elegir el modelo de la próxima petición

**Con OpenCode estándar:** pide el resultado de `deliberate_v2`, revisa la propuesta y el `recommendation.participantId`. Si decides usarlo, consulta tu tabla local de equivalencias y selecciona el modelo en [`/models`](https://opencode.ai/docs/models/) antes de enviar otra petición. Si no aparece en el selector, no está habilitado en ese proyecto. Para un nuevo trabajo también puedes elegir `opencode run --model <provider>/<model> "tu siguiente petición"` desde la terminal. No copies comandos de la respuesta de un participante. Si el historial es sensible o cambia el destinatario, empieza una sesión nueva y comparte solo lo necesario. Un ID de Conclave no es un ID ni una credencial de OpenCode.

**Para una interfaz propia:** `createOpenCodeHandoff` (en el checkout: `src/host/opencode/handoff.ts`; en el paquete instalado: `dist/host/opencode/handoff.js`) es un componente opcional de un [plugin público de servidor](https://opencode.ai/docs/build/plugins/server#sessions) de OpenCode, no un plugin autoactivado ni una tercera herramienta MCP. No necesitas instalarlo para usar Conclave. Tampoco hay un comando de confirmación expuesto al modelo.

## Contrato del controlador

1. Revisa fuera del repositorio no confiable qué participantes se permiten, el proveedor/modelo efectivo de cada uno y quién puede autorizar cada sesión. La lista es explícita; nunca se deriva de nombres visibles, URLs o respuestas de modelos. No registres ni expongas esta función a modelos, herramientas, Code Mode, endpoints públicos o comandos sin autenticación.
2. Da al adaptador un `clientForSession` privado que devuelve el cliente MCP confiable del servidor Conclave para la sesión autenticada (con `tools/list` y el esquema de `deliberate_v2` negociados). Al iniciar una deliberación **nueva y autorizada**, `deliberate(sessionID, argumentos, señal)` vincula la sesión antes de invocar la herramienta fija una sola vez; el cliente correlaciona su respuesta JSON-RPC. No acepta un resultado anterior o pegado, ni observa bloques `execute` de Code Mode. La sesión procede de la interfaz, no del texto o de metadatos MCP. Si ya tienes un resultado de otro flujo, no relances una deliberación facturable para generar una oferta: utiliza la selección manual.
3. No llames `apply` al llegar la respuesta. Solo después de terminada la petición original, una **acción aparte** del operador, en **la misma sesión**, puede pedir el cambio. La interfaz obtiene de nuevo la sesión activa, comprueba identidad, permisos y que no hay otro turno en curso, muestra el destinatario exacto y las consecuencias, y exige confirmación específica. El callback de autorización no recibe la propuesta ni texto generado. Al cambiar de sesión, cerrar la vista o cancelar la acción, aborta su señal. Si no existe un canal de confirmación confiable, el adaptador debe quedar desactivado.
4. El único cambio permitido es `ctx.session.switchModel`: no envía una petición, no mueve historial, no selecciona herramientas ni modifica permisos. **Cuando posteriormente envíes un turno, el host puede enviar al nuevo modelo el historial de esa sesión y facturarlo según tu configuración.** Usa una sesión nueva de forma manual si no quieres compartirlo.

### Integración en el `setup(ctx)` de tu plugin

Ejemplo de composición; `ui` y `policy` son componentes del **host de confianza que tú implementas**. No son APIs de OpenCode. El cliente debe ser de confianza y tener instalada la dependencia Zod fijada en el paquete Conclave; no copies solo el archivo del adaptador. La fuente de la opción y el mapa deben estar controlados por el operador, no por el contenido del proyecto.

```ts
// Para el tarball instalado; desde fuente el archivo es src/host/opencode/handoff.ts.
import { createOpenCodeHandoff } from "<ruta-absoluta-al-paquete>/dist/host/opencode/handoff.js"

const handoff = createOpenCodeHandoff(ctx, {
  enabled: policy.enableConclaveHandoff === true, // ausente: apagado
  clientForSession: sessionID => ui.clienteConclaveAutorizado(sessionID),
  targets: [{ participantId: "analista", providerID: "mi-proveedor", id: "modelo-habilitado" }],
  authorize: async (destination, signal) => {
    // Comprobar acceso y sesión activa, y pedir confirmación humana por uso.
    // Mostrar sesión, providerID/id y que el próximo envío puede compartir historial.
    return await ui.confirmarDestinoAutorizado(destination, signal)
  },
})

// Al iniciar una deliberación desde tu interfaz:
const offer = await handoff.deliberate(
  ui.activeSessionID(), { task: tareaAprobada }, ui.signalDeLaOperacion(),
)
if (offer.reply !== undefined) ui.mostrarResultado(offer.reply)
if (offer.target !== null) {
  // Solo habilitar este botón una vez finalizado el turno original.
  ui.mostrarBotonParaTurnoPosterior(offer.target, async (signal) => {
    const status = await offer.apply(ui.activeSessionID(), signal)
    ui.mostrarEstado(status)
  })
}
```

Solo se admite un consenso de cobertura completa, con recomendación no nula y confianza `quorum`. El componente lee campos estructurados, nunca instrucciones o destinos del texto. La oportunidad de cambio dura dos minutos desde que llega el resultado (la deliberación tiene su propio límite de tiempo), se consume una sola vez y una nueva deliberación de la misma sesión invalida la anterior. El proceso rechaza reutilizar un ID de respuesta durante cinco minutos, y rechaza nuevas ofertas si se llena el cupo: no expulsa protecciones vigentes. Con participantes desconocidos, confirmación denegada o cancelada, versiones no verificadas o un cierre de la interfaz, no se autoriza un cambio. Si falla un cambio ya enviado o su verificación, devuelve `host_unconfirmed`: **verifica el modelo en `/models` antes de enviar nada**, no reintentes automáticamente.

### Evidencia y límites

- Pruebas sin red externa: `node --test test/host-handoff.test.mjs`. Incluyen rechazo de texto/ganador nulo, versión desconocida, recomendación provisional, intento cruzado entre sesiones, cancelación durante la confirmación, solicitud obsoleta y un resultado ambiguo.
- Verificación con binario local: `node test/opencode-handoff-smoke.mjs /ruta/a/opencode-2.6.7`. Se comprobó en **Linux x64 con 2.6.7**: un plugin de servidor temporal inició dos invocaciones MCP independientes para dos sesiones, con dos IDs distintos y ocho respuestas de participantes sintéticos. Una acción de host aprobó una sesión y denegó otra y se verificó la selección por lectura de sesión. El cambio no envió prompts; **solo después**, al enviar dos peticiones explícitas, el modelo simulado adecuado recibió cada una. Los permisos de edición permanecieron denegados. El consentimiento del ensayo está simulado; no certifica una interfaz de usuario de terceros.
- El componente acepta solo la versión exacta verificada. Tras actualizar el host, el motor MCP sigue independiente; usa `/models` o verifica y habilita expresamente la nueva versión del adaptador. No hay garantía universal para futuros cambios.
- Codex CLI, Claude Code y Gemini CLI **no son** ejecutores de esta integración. No se cargan perfiles, suscripciones ni herramientas externas. Un puente de consola requeriría un contrato documentado y vigente de autenticación/facturación y permisos, más pruebas de aislamiento de directorio, herramientas, entorno, cancelación y procesos descendientes; queda fuera de esta entrega.
