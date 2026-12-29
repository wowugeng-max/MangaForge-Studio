import type {
  CreateKernelJobInput,
  KernelApiError,
  KernelContractListItem,
  KernelJobDetail,
  KernelRequest,
  ProjectStoryFlow,
  ProjectTrackingLedger,
} from './types'
import { CHAPTER_KERNEL_VERBS } from './types'

export { CHAPTER_KERNEL_VERBS }
export type {
  CreateKernelJobInput,
  KernelApiError,
  KernelContractListItem,
  KernelJobAction,
  KernelJobDetail,
  KernelJobProgress,
  KernelRequest,
} from './types'

function fail(status: number, data: any, fallback = 'UNKNOWN'): KernelApiError {
  return {
    ok: false,
    status,
    code: String(data?.code || fallback),
    message: String(data?.error || data?.message || ''),
  }
}

export function createKernelJobApi(request: KernelRequest) {
  return {
    async createJob(input: CreateKernelJobInput): Promise<{ ok: true; jobId: string } | KernelApiError> {
      const body: Record<string, unknown> = {
        project_id: input.projectId,
        subject_type: 'chapter',
        subject_id: input.chapterId,
        verb: CHAPTER_KERNEL_VERBS[input.action],
        model_id: input.modelId,
      }
      if (input.contractIds?.length) body.contract_ids = input.contractIds
      if (input.candidateModelIds?.length) body.candidate_model_ids = input.candidateModelIds
      const { status, data } = await request('POST', '/kernel/jobs', body)
      const jobId = String(data?.job?.id || '')
      if (status >= 200 && status < 300 && jobId) return { ok: true, jobId }
      return fail(status, data)
    },

    async createJobByVerb(input: {
      projectId: number
      chapterId: number
      modelId: number
      candidateModelIds?: number[]
      verb: string
      userBrief?: { title?: string; genre?: string; idea?: string; length_target?: string; constraints?: string }
      subjectType?: 'chapter' | 'project' | 'pack'
      subjectId?: number
      subjectKey?: string
      verbParams?: Record<string, unknown>
    }): Promise<{ ok: true; jobId: string } | KernelApiError> {
      const body: Record<string, unknown> = {
        project_id: input.projectId,
        subject_type: input.subjectType || 'chapter',
        subject_id: input.subjectType === 'project'
          ? Number(input.subjectId || input.projectId)
          : input.subjectType === 'pack'
            ? 0
            : input.chapterId,
        verb: input.verb,
        model_id: input.modelId,
      }
      if (input.candidateModelIds?.length) body.candidate_model_ids = input.candidateModelIds
      if (input.subjectKey) body.subject_key = input.subjectKey
      if (input.userBrief && String(input.userBrief.length_target || '').trim()) {
        body.user_brief = input.userBrief
      }
      if (input.verbParams) body.verb_params = input.verbParams
      const { status, data } = await request('POST', '/kernel/jobs', body)
      const jobId = String(data?.job?.id || '')
      if (status >= 200 && status < 300 && jobId) return { ok: true, jobId }
      return fail(status, data)
    },

    async getJob(jobId: string): Promise<KernelJobDetail | KernelApiError> {
      const { status, data } = await request('GET', `/kernel/jobs/${jobId}`)
      if (status >= 200 && status < 300 && data?.ok && data?.job) return data as KernelJobDetail
      return fail(status, data, 'JOB_NOT_FOUND')
    },

    async cancelJob(jobId: string): Promise<{ ok: true } | KernelApiError> {
      const { status, data } = await request('POST', `/kernel/jobs/${jobId}/cancel`)
      if (status >= 200 && status < 300 && data?.ok !== false) return { ok: true }
      return fail(status, data)
    },

    async commitJob(jobId: string, candidateId: string): Promise<{ ok: true; commits: unknown[] } | KernelApiError> {
      const { status, data } = await request('POST', `/kernel/jobs/${jobId}/commit`, { candidate_id: candidateId })
      if (status >= 200 && status < 300 && data?.ok !== false) return { ok: true, commits: data?.commits || [] }
      return fail(status, data)
    },

    async getArtifactContent(artifactId: string): Promise<
      | { ok: true; content: string; truncated: boolean; artifact: { id: string; rel_path: string; artifact_kind: string } }
      | KernelApiError
    > {
      const { status, data } = await request('GET', `/kernel/artifacts/${artifactId}/content`)
      if (status >= 200 && status < 300 && data?.ok) {
        return {
          ok: true,
          content: String(data.content || ''),
          truncated: Boolean(data.truncated),
          artifact: data.artifact || { id: artifactId, rel_path: '', artifact_kind: '' },
        }
      }
      return fail(status, data, 'ARTIFACT_NOT_FOUND')
    },

    async listContracts(): Promise<{ ok: true; contracts: KernelContractListItem[] } | { ok: false; message: string }> {
      const { status, data } = await request('GET', '/kernel/contracts')
      if (status >= 200 && status < 300 && data?.ok) {
        return { ok: true, contracts: Array.isArray(data.contracts) ? data.contracts : [] }
      }
      return { ok: false, message: String(data?.error || data?.message || 'CONTRACTS_UNAVAILABLE') }
    },

    async listJobs(filter: { projectId?: number; verb?: string; subjectKey?: string } = {}) {
      const query = new URLSearchParams()
      if (filter.projectId) query.set('project_id', String(filter.projectId))
      if (filter.verb) query.set('verb', filter.verb)
      if (filter.subjectKey) query.set('subject_key', filter.subjectKey)
      const suffix = query.toString() ? `?${query.toString()}` : ''
      const { status, data } = await request('GET', `/kernel/jobs${suffix}`)
      if (status >= 200 && status < 300 && data?.ok) {
        return { ok: true as const, jobs: Array.isArray(data.jobs) ? data.jobs : [] }
      }
      return fail(status, data)
    },

    async getVerbDefaults() {
      const { status, data } = await request('GET', '/kernel/verb-defaults')
      if (status >= 200 && status < 300 && data?.ok) {
        return { ok: true as const, defaults: data.defaults || {} }
      }
      return fail(status, data)
    },

    async putVerbDefaults(defaults: Record<string, string[]>) {
      const { status, data } = await request('PUT', '/kernel/verb-defaults', { defaults })
      if (status >= 200 && status < 300 && data?.ok) {
        return { ok: true as const, defaults: data.defaults || defaults }
      }
      return fail(status, data)
    },

    async getTrackingLedger(projectId: number): Promise<{ ok: true; ledger: ProjectTrackingLedger } | KernelApiError> {
      const { status, data } = await request('GET', `/kernel/projects/${projectId}/tracking-ledger`)
      if (status >= 200 && status < 300 && data?.ok && data?.ledger) {
        return { ok: true, ledger: data.ledger as ProjectTrackingLedger }
      }
      return fail(status, data)
    },

    async saveTrackingLedger(
      projectId: number,
      files: Array<{ rel_path: string; content: string }>,
      note?: string,
    ): Promise<{ ok: true; jobId: string; savedPaths: string[]; ledger: ProjectTrackingLedger } | KernelApiError> {
      const { status, data } = await request('PUT', `/kernel/projects/${projectId}/tracking-ledger`, { files, note })
      if (status >= 200 && status < 300 && data?.ok && data?.ledger) {
        return {
          ok: true,
          jobId: String(data.job_id || ''),
          savedPaths: Array.isArray(data.saved_paths) ? data.saved_paths : [],
          ledger: data.ledger as ProjectTrackingLedger,
        }
      }
      return fail(status, data)
    },

    async getStoryFlow(projectId: number): Promise<{ ok: true; flow: ProjectStoryFlow } | KernelApiError> {
      const { status, data } = await request('GET', `/kernel/projects/${projectId}/story-flow`)
      if (status >= 200 && status < 300 && data?.ok && data?.flow) {
        return { ok: true, flow: data.flow as ProjectStoryFlow }
      }
      return fail(status, data)
    },

    async syncOutlineChapters(projectId: number): Promise<
      | { ok: true; createdCount: number; totalChapters: number }
      | KernelApiError
    > {
      const { status, data } = await request('POST', `/kernel/projects/${projectId}/sync-outline-chapters`)
      if (status >= 200 && status < 300 && data?.ok) {
        return {
          ok: true,
          createdCount: Number(data.created_count || 0),
          totalChapters: Number(data.total_chapters || 0),
        }
      }
      return fail(status, data)
    },
  }
}

export function axiosKernelRequest(apiClient: { request: (config: any) => Promise<any> }): KernelRequest {
  return async (method, path, body) => {
    const res = await apiClient.request({
      method,
      url: path,
      data: body,
      validateStatus: () => true,
    })
    return { status: Number(res?.status || 0), data: res?.data }
  }
}
