export type KernelPromptVars = {
  scope_files: string
  chapter_no: string
  chapter_pad: string
  chapter_title: string
  previous_chapter_file: string
  report_path: string
  review_path: string
  skill_name: string
  user_brief_file: string
  word_target_min?: string
  word_target_max?: string
}

export const KERNEL_PROMPT_VARIABLES = [
  'scope_files', 'chapter_no', 'chapter_pad', 'chapter_title',
  'previous_chapter_file', 'report_path', 'review_path', 'skill_name',
  'user_brief_file', 'word_target_min', 'word_target_max',
] as const

const VAR_PATTERN = /\{\{\s*([^{}]*?)\s*\}\}/g

export function findUnknownVariables(template: string): string[] {
  const unknown: string[] = []
  for (const match of String(template || '').matchAll(VAR_PATTERN)) {
    const name = match[1]
    if (!(KERNEL_PROMPT_VARIABLES as readonly string[]).includes(name) && !unknown.includes(name)) unknown.push(name)
  }
  return unknown
}

const DEFAULT_VAR_VALUES: Partial<Record<string, string>> = {
  word_target_min: '2000',
  word_target_max: '2800',
}

export function renderKernelTemplate(template: string, vars: KernelPromptVars): string {
  const unknown = findUnknownVariables(template)
  if (unknown.length) {
    throw Object.assign(new Error(`unknown template variables: ${unknown.join(', ')}`), { code: 'CONTRACT_INVALID' })
  }
  return String(template || '').replace(VAR_PATTERN, (_, name: string) => {
    const val = (vars as any)[name]
    if (val !== undefined && val !== null && String(val) !== '') return String(val)
    return DEFAULT_VAR_VALUES[name] ?? ''
  })
}
