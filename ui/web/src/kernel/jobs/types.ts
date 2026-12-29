export type KernelJobAction = 'review' | 'deslop' | 'apply'

export const CHAPTER_KERNEL_VERBS: Record<KernelJobAction, string> = {
  review: 'review_chapter',
  deslop: 'deslop_chapter',
  apply: 'apply_review',
}

export type KernelRequest = (
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown,
) => Promise<{ status: number; data: any }>

export type CreateKernelJobInput = {
  projectId: number
  chapterId: number
  modelId: number
  candidateModelIds?: number[]
  action: KernelJobAction
  contractIds?: string[]
}

export type TrackingLedgerFile = {
  rel_path: string
  content: string
  byte_size: number
  sha256: string
  updated_at: string
  source_verb: string
  source_job_id: string
}

export type ProjectTrackingLedger = {
  project_id: number
  files: TrackingLedgerFile[]
  state_json: Record<string, unknown> | null
  state_summary: {
    has_state_json: boolean
    last_committed_chapter: number | null
    state_revision: number | null
    file_count: number
  }
  stale_after_apply_review: boolean
  latest_tracking_at: string | null
  latest_apply_review_at: string | null
}

export type KernelActivityStep = {
  ts: string
  kind: 'agent' | 'read' | 'write' | 'bash' | 'search' | 'think' | 'message' | 'status'
  label: string
  detail?: string
}

export type KernelLiveActivity = {
  driver: 'claude-code' | 'codex' | ''
  model_name: string
  current_step: string
  active_agent: string
  tool_calls: number
  touched_files: string[]
  steps: KernelActivityStep[]
  usage: {
    input_tokens: number
    output_tokens: number
    thinking_tokens: number
    cost_usd: number | null
  }
}

export type KernelJobProgress = {
  job_id: string
  candidate_id: string
  phase: string
  elapsed_ms: number
  hint: string
  error_code: string
  error_message?: string
  activity?: KernelLiveActivity | null
}

export type ProjectStoryFlow = {
  project_id: number
  counts: {
    worldbuilding: number
    characters: number
    outlines: number
    chapter_outlines: number
    chapters: number
    written_chapters: number
    unlinked_outline_chapters: number
  }
  unlinked_outline_nos: number[]
  next_empty_chapter: {
    id: number
    chapter_no: number
    title: string
    has_outline: boolean
  } | null
  tracking: {
    has_state_json: boolean
    last_committed_chapter: number | null
    state_revision: number | null
    file_count: number
    stale_after_apply_review: boolean
    latest_tracking_at: string | null
  }
  active_jobs: Array<{
    id: string
    verb: string
    status: string
    subject_type: string
    subject_id: number
    error_code: string
    error_message: string
    created_at: string
    progress: KernelJobProgress | null
  }>
  recent_failed_job: {
    id: string
    verb: string
    subject_id: number
    error_code: string
    error_message: string
    finished_at: string | null
    progress: KernelJobProgress | null
  } | null
  recommended_action: {
    key: string
    label: string
    reason: string
  }
}

export type KernelJobDetail = {
  ok: boolean
  job: { id: string; status: string; error_code?: string; error_message?: string; verb?: string; subject_key?: string }
  candidates: Array<{
    id: string
    contract_id: string
    status: string
    error_code?: string
    last_message_excerpt?: string
    metadata?: string
  }>
  artifacts: Array<{
    id: string
    candidate_id: string
    rel_path: string
    artifact_kind: string
    byte_size?: number
  }>
  progress?: KernelJobProgress
}

export type KernelContractListItem = {
  id: string
  label: string
  verb?: string
  implemented: boolean
}

export type KernelApiError = { ok: false; status: number; code: string; message: string }
