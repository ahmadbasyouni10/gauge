import { esc } from './format.js'

// The first match wins, so a maker's coding tool can sit above its models.
const marks: [RegExp, string][] = [
  [/qwen/i,'qwen'], [/gemma|google/i,'google'], [/ministral|mistral|devstral|codestral/i,'mistral'],
  [/\bphi\b|phi-|microsoft/i,'microsoft'], [/granite|ibm/i,'ibm'], [/smollm|hugging/i,'huggingface'],
  [/nemo|nvidia/i,'nvidia'], [/deepseek/i,'deepseek'], [/llama[- ]?\d|\bmeta\b/i,'meta'],
  [/codex|gpt-oss|openai/i,'openai'], [/opencode/i,'opencode'], [/ollama/i,'ollama'], [/lm[- ]studio/i,'lmstudio'],
  [/vllm/i,'vllm'], [/goose/i,'goose'], [/cline/i,'cline'], [/openhands/i,'openhands'], [/openclaw/i,'openclaw'],
  [/\bmlx\b/i,'apple'],
]

/** A maker's mark beside its name. The name always carries the meaning. */
export function logo(name: string, size: 's' | 'm' | 'l' = 'm'): string {
  const mark = marks.find(([test]) => test.test(name))?.[1]
  return `<span class="logo" data-size="${size}" ${mark ? `data-mark="${mark}"` : ''} aria-hidden="true">${mark ?
    `<img src="logos/${mark}.svg" alt="" draggable="false">` : esc(name.trim().charAt(0).toUpperCase())}</span>`
}
