import type { Model, ModelCapabilities } from "../schema.ts"

/** Only deliberate, operator-declared hints can cross the participant boundary.
 * Do not spread arbitrary model/adapter records: they may contain private URLs,
 * secrets or host permissions. Explicit false is different from "unknown". */
export function declaredCapabilities(input:ModelCapabilities|undefined):ModelCapabilities|undefined {
  if (!input) return undefined
  const result:ModelCapabilities={}
  for(const flag of ["reasoning","vision","toolCall","structuredOutput"] as const){
    if(typeof input[flag]==="boolean") result[flag]=input[flag]
  }
  if(input.speed==="fast"||input.speed==="standard"||input.speed==="slow") result.speed=input.speed
  return Object.keys(result).length ? result : undefined
}

export function publicDescriptor(m:Model) {
  const context=m.limit?.context
  return {id:m.id,name:m.name,
    adapter:m.adapter==="openai-compatible"||m.adapter==="anthropic"||m.adapter==="gemini"?m.adapter:null,
    providerModelId:typeof m.providerModelId==="string" && m.providerModelId.length>0 && m.providerModelId.length<=200 ? m.providerModelId:null,
    contextTokens:context!==undefined && Number.isSafeInteger(context) && context>0 && context<=10_000_000 ? context:null,
    capabilities:declaredCapabilities(m.capabilities)??null}
}
