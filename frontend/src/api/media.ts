import { getDesktopRuntime, isDesktopApp, saveCompletedFile } from './desktopRuntime.ts';
import { getReceiptDisplayName } from '../services/saveReceipt.ts';
import type { ReleaseVariables } from '../services/releaseBriefContract';

const BROWSER_BASE = '/api';

export interface VideoFormat {
  id: string;
  label: string;
  height: number;
}

export interface VideoInfo {
  title: string;
  thumbnail: string;
  duration: number | null;
  uploader: string;
  webpage_url: string;
  formats: VideoFormat[];
}

export interface ProgressEvent {
  type: 'progress';
  percent: number;
  phase?: 'preparing' | 'downloading' | 'processing' | 'finalizing';
  speed: string;
  eta: string;
  fragment_current?: number | null;
  fragment_total?: number | null;
}

export interface DoneEvent {
  type: 'done';
  filename: string;
}

export interface ErrorEvent {
  type: 'error';
  message: string;
}

export type SSEEvent = ProgressEvent | DoneEvent | ErrorEvent;

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const runtime = await getDesktopRuntime();
  const headers = new Headers(options?.headers);
  if (options?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (runtime) headers.set('X-Eclipse-Media-Session', runtime.sessionToken);

  const res = await fetch(`${runtime?.baseUrl ?? BROWSER_BASE}${path}`, { ...options, headers });

  const data = await res.json().catch(() => ({ detail: res.statusText }));

  if (!res.ok) {
    const message = typeof data.detail === 'string'
      ? data.detail
      : data.detail?.[0]?.msg ?? 'Ошибка сервера';
    throw new Error(message);
  }

  return data;
}

async function apiBlob(path: string): Promise<Blob> {
  const runtime = await getDesktopRuntime();
  const headers = new Headers();
  if (runtime) headers.set('X-Eclipse-Media-Session', runtime.sessionToken);
  const response = await fetch(`${runtime?.baseUrl ?? BROWSER_BASE}${path}`, { headers });
  if (!response.ok) {
    const data = await response.json().catch(() => ({ detail: 'Не удалось получить файл' }));
    throw new Error(typeof data.detail === 'string' ? data.detail : 'Не удалось получить файл');
  }
  return response.blob();
}

export async function fetchInfo(url: string, proxy?: string): Promise<VideoInfo> {
  const res = await apiFetch<{ ok: boolean; data: VideoInfo }>('/info', {
    method: 'POST',
    body: JSON.stringify({ url, proxy: proxy || undefined }),
  });
  return res.data;
}

export async function startDownload(params: {
  url: string;
  format: 'video' | 'audio';
  format_id?: string;
  format_height?: number;
  audio_format?: string;
  audio_quality?: string;
  proxy?: string;
  rights_confirmed: boolean;
  preset?: 'standard' | 'archive';
  subtitle_mode?: 'none' | 'manual' | 'auto';
  subtitle_lang?: string;
}): Promise<string> {
  const res = await apiFetch<{ ok: boolean; data: { job_id: string } }>('/download', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  return res.data.job_id;
}

export function subscribeProgress(
  jobId: string,
  onEvent: (e: SSEEvent) => void,
): () => void {
  const controller = new AbortController();

  void (async () => {
    try {
      const runtime = await getDesktopRuntime();
      const headers = new Headers();
      if (runtime) headers.set('X-Eclipse-Media-Session', runtime.sessionToken);
      const response = await fetch(`${runtime?.baseUrl ?? BROWSER_BASE}/progress/${jobId}`, {
        headers,
        signal: controller.signal,
      });
      if (!response.ok || !response.body) throw new Error('Progress stream unavailable');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let terminal = false;

      while (!terminal) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          const data = frame.split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n');
          if (!data) continue;
          try {
            const parsed = JSON.parse(data) as SSEEvent;
            onEvent(parsed);
            terminal = parsed.type === 'done' || parsed.type === 'error';
          } catch {
            // Ignore malformed or partial frames without terminating a healthy stream.
          }
        }
        if (done) break;
      }
    } catch {
      if (!controller.signal.aborted) {
        onEvent({ type: 'error', message: 'Потеряно соединение с сервером' });
      }
    }
  })();

  return () => controller.abort();
}

export function getFileUrl(jobId: string): string {
  return `${BROWSER_BASE}/file/${jobId}`;
}

export async function testProxy(proxy: string): Promise<{ ok: boolean; message: string }> {
  return apiFetch('/proxy-test', {
    method: 'POST',
    body: JSON.stringify({ proxy }),
  });
}

export async function deleteJob(jobId: string): Promise<void> {
  await apiFetch(`/job/${jobId}`, { method: 'DELETE' });
}

export interface LocalEditCapability {
  enabled: boolean;
  ready: boolean;
  mode: 'desktop-local' | 'preview-only';
  profile: 'mp4-h264-aac-720p-v1';
  maxSourceBytes: number;
  maxSourceMs: number;
  maxClipMs: number;
  reason: string | null;
}

export interface LocalEditSourceOption {
  jobId: string;
  filename: string;
}

export interface LocalEditSource extends LocalEditSourceOption {
  assetId: string;
  sha256: string;
  sizeBytes: number;
  durationMs: number;
  hasAudio: boolean;
}

export type LocalEditRunState =
  | 'approved'
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export interface LocalEditRun {
  runId: string;
  state: LocalEditRunState;
  phase: 'waiting' | 'verifying' | 'encoding' | 'validating' | 'complete' | 'failed' | 'cancelled';
  createdAt: number;
  planDigest: string;
  source: LocalEditSource;
  errorCode?: string;
  result?: {
    jobId: string;
    filename: string;
    sha256: string;
    sizeBytes: number;
    durationMs: number;
  };
}

export async function getLocalEditCapability(): Promise<LocalEditCapability> {
  const res = await apiFetch<{ ok: boolean; data: LocalEditCapability }>('/local-edit/capability');
  return res.data;
}

export async function listLocalEditSources(): Promise<LocalEditSourceOption[]> {
  const res = await apiFetch<{ ok: boolean; data: LocalEditSourceOption[] }>('/local-edit/sources');
  return res.data;
}

export async function registerLocalEditSource(jobId: string): Promise<LocalEditSource> {
  const res = await apiFetch<{ ok: boolean; data: LocalEditSource }>('/local-edit/source', {
    method: 'POST',
    body: JSON.stringify({ job_id: jobId }),
  });
  return res.data;
}

export async function approveLocalEdit(planJson: string, rightsConfirmed: boolean): Promise<{
  runId: string;
  approvalToken: string;
  expiresInSeconds: number;
  planDigest: string;
}> {
  const res = await apiFetch<{
    ok: boolean;
    data: {
      runId: string;
      approvalToken: string;
      expiresInSeconds: number;
      planDigest: string;
    };
  }>('/local-edit/approve', {
    method: 'POST',
    body: JSON.stringify({ plan_json: planJson, rights_confirmed: rightsConfirmed }),
  });
  return res.data;
}

export async function startLocalEdit(
  runId: string,
  approvalToken: string,
  planJson: string,
): Promise<LocalEditRun> {
  const res = await apiFetch<{ ok: boolean; data: LocalEditRun }>('/local-edit/start', {
    method: 'POST',
    body: JSON.stringify({
      run_id: runId,
      approval_token: approvalToken,
      plan_json: planJson,
    }),
  });
  return res.data;
}

export async function getLocalEditRun(runId: string): Promise<LocalEditRun> {
  const res = await apiFetch<{ ok: boolean; data: LocalEditRun }>(`/local-edit/run/${encodeURIComponent(runId)}`);
  return res.data;
}

export async function cancelLocalEdit(runId: string): Promise<LocalEditRun> {
  const res = await apiFetch<{ ok: boolean; data: LocalEditRun }>(
    `/local-edit/run/${encodeURIComponent(runId)}`,
    { method: 'DELETE' },
  );
  return res.data;
}

export interface RenderQueueCapability {
  enabled: boolean;
  ready: boolean;
  mode: 'local-queue' | 'preview-only';
  reason: string | null;
  limits: {
    maxRunning: 1;
    maxQueued: 2;
    timeoutSeconds: number;
    minFreeBytes: number;
    maxOutputBytes: number;
  };
}

export type RenderQueueJobState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface RenderQueueJob {
  jobId: string;
  state: RenderQueueJobState;
  phase: 'waiting' | 'validating' | 'rendering' | 'verifying' | 'complete' | 'failed' | 'cancelled';
  format: '16:9' | '9:16' | '1:1';
  createdAt: number;
  updatedAt: number;
  requestDigest: string;
  errorCode: string | null;
  result: null | { filename: string; sha256: string; sizeBytes: number };
}

export interface RenderQueueAuditEvent {
  timestamp: number;
  event: string;
  jobId: string | null;
  format: string | null;
  state: string | null;
  errorCode: string | null;
  resultBytes: number | null;
}

export interface ReleaseRenderRequest {
  schemaVersion: 'eclipse.release-render-request.v1';
  variables: ReleaseVariables;
  review: {
    claimsReviewed: true;
    noSensitiveData: true;
    previewReviewed: true;
  };
}

export async function getRenderQueueCapability(signal?: AbortSignal): Promise<RenderQueueCapability> {
  const response = await apiFetch<{ ok: boolean; data: RenderQueueCapability }>('/render-queue/capability', { signal, cache: 'no-store' });
  if (response?.ok !== true || typeof response.data?.ready !== 'boolean'
    || typeof response.data.enabled !== 'boolean'
    || (response.data.ready && (!response.data.enabled || response.data.mode !== 'local-queue'))
    || (!response.data.ready && response.data.mode !== 'preview-only')) {
    throw new Error('Не удалось подтвердить режим рендера.');
  }
  return response.data;
}

function validQueueJob(job: RenderQueueJob): boolean {
  if (typeof job?.jobId !== 'string' || !/^[a-f0-9]{32}$/.test(job.jobId)
    || !['16:9', '9:16', '1:1'].includes(job.format)) return false;
  if (job.state === 'succeeded') {
    return job.phase === 'complete' && typeof job.result?.filename === 'string'
      && Number.isSafeInteger(job.result.sizeBytes) && job.result.sizeBytes > 0
      && typeof job.result.sha256 === 'string' && /^[a-f0-9]{64}$/.test(job.result.sha256);
  }
  if (job.result != null) return false;
  if (job.state === 'queued') return job.phase === 'waiting';
  if (job.state === 'running') return ['validating', 'rendering', 'verifying'].includes(job.phase);
  return (job.state === 'cancelled' || job.state === 'failed') && job.phase === job.state;
}

export async function listRenderQueueJobs(signal?: AbortSignal): Promise<RenderQueueJob[]> {
  const response = await apiFetch<{ ok: boolean; data: RenderQueueJob[] }>('/render-queue/jobs', { signal, cache: 'no-store' });
  if (response?.ok !== true || !Array.isArray(response.data) || !response.data.every(validQueueJob)) {
    throw new Error('Не удалось проверить список задач.');
  }
  return response.data;
}

export async function listRenderQueueAudit(signal?: AbortSignal): Promise<RenderQueueAuditEvent[]> {
  const response = await apiFetch<{ ok: boolean; data: RenderQueueAuditEvent[] }>('/render-queue/audit', { signal, cache: 'no-store' });
  if (response?.ok !== true || !Array.isArray(response.data) || !response.data.every(event =>
    typeof event?.event === 'string' && Number.isFinite(event.timestamp)
    && (event.jobId == null || typeof event.jobId === 'string'))) throw new Error('Журнал недоступен.');
  return response.data;
}

// A lost response can mean the job is already running. Never replay a write.
async function queueWrite<T>(path: string, options: RequestInit): Promise<{ ok: boolean; data: T }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    return await apiFetch(path, { ...options, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted || error instanceof TypeError) {
      throw new Error('Ответ не получен. Проверьте очередь перед повтором.', { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function approveRenderQueue(request: ReleaseRenderRequest): Promise<{ approvalToken: string; expiresInSeconds: number }> {
  const response = await queueWrite<{ approvalToken: string; expiresInSeconds: number }>(
    '/render-queue/approvals',
    { method: 'POST', body: JSON.stringify(request) },
  );
  if (response?.ok !== true || typeof response.data?.approvalToken !== 'string' || !response.data.approvalToken.trim()) {
    throw new Error('Не удалось подтвердить разрешение на рендер.');
  }
  return response.data;
}

export async function submitRenderQueue(request: ReleaseRenderRequest, approvalToken: string): Promise<RenderQueueJob> {
  const response = await queueWrite<RenderQueueJob>('/render-queue/jobs', {
    method: 'POST',
    headers: { 'X-Eclipse-Render-Approval': approvalToken },
    body: JSON.stringify(request),
  });
  if (response?.ok !== true || !validQueueJob(response.data)) {
    throw new Error('Добавление не подтверждено. Проверьте очередь перед повтором.');
  }
  return response.data;
}

export async function cancelRenderQueue(jobId: string): Promise<RenderQueueJob> {
  const response = await queueWrite<RenderQueueJob>(
    `/render-queue/jobs/${encodeURIComponent(jobId)}`,
    { method: 'DELETE' },
  );
  if (response?.ok !== true || !validQueueJob(response.data) || response.data.jobId !== jobId) {
    throw new Error('Отмена не подтверждена. Проверьте состояние задачи.');
  }
  return response.data;
}

export async function downloadRenderQueueResult(job: RenderQueueJob): Promise<string> {
  if (job.state !== 'succeeded' || !job.result) throw new Error('Результат ещё не готов');
  const { filename, sizeBytes, sha256 } = job.result;
  if (!/^[0-9a-f]{32}$/.test(job.jobId) || !/^[0-9a-f]{64}$/.test(sha256)
      || !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > 512 * 1024 * 1024
      || !/^eclipse-release-(landscape|vertical|square)-[0-9a-f]{8}\.mp4$/.test(filename)
      || !filename.endsWith('-' + job.jobId.slice(0, 8) + '.mp4')) {
    throw new Error('Не удалось проверить данные рендера.');
  }
  if (isDesktopApp()) {
    const receipt = await saveCompletedFile(job.jobId, filename, { sizeBytes, sha256 });
    return receipt.saved
      ? 'Копия сохранена и проверена по SHA-256. Файл «' + getReceiptDisplayName(receipt.filename, filename) + '».'
      : 'Сохранение отменено.';
  }
  const blob = await apiBlob(`/render-queue/jobs/${encodeURIComponent(job.jobId)}/file`);
  if (blob.size !== sizeBytes) throw new Error('Размер MP4 не совпал с результатом рендера.');
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
  const hash = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  if (hash !== sha256) throw new Error('Контрольная сумма MP4 не совпала. Повторите загрузку.');
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  try { anchor.click(); } finally { window.setTimeout(() => URL.revokeObjectURL(url), 10000); }
  return 'MP4 проверен и передан браузеру. Проверьте загрузки.';
}

export interface TranscriptSegment {
  start: string;
  end: string;
  text: string;
}

export interface TranscriptResult {
  title: string;
  uploader: string;
  duration: number | null;
  language: string;
  auto_generated: boolean;
  segments_count: number;
  text: string;
  segments: TranscriptSegment[];
}

export async function fetchTranscript(url: string, lang = 'auto', rightsConfirmed = false): Promise<TranscriptResult> {
  const res = await apiFetch<{ ok: boolean; data: TranscriptResult }>('/transcript', {
    method: 'POST',
    body: JSON.stringify({ url, lang, rights_confirmed: rightsConfirmed }),
  });
  return res.data;
}

export function formatDuration(seconds: number | null): string {
  if (!seconds) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}
