import { useEffect, useState } from 'react';
import {
  approveRenderQueue,
  cancelRenderQueue,
  downloadRenderQueueResult,
  getRenderQueueCapability,
  listRenderQueueAudit,
  listRenderQueueJobs,
  submitRenderQueue,
  type ReleaseRenderRequest,
  type RenderQueueAuditEvent,
  type RenderQueueCapability,
  type RenderQueueJob,
} from '../api/media';
import type { ReleaseVariables } from '../services/releaseBriefContract';

interface RenderQueuePanelProps {
  variables: ReleaseVariables | null;
  previewReviewed: boolean;
}

const STATE_LABELS: Record<RenderQueueJob['state'], string> = {
  queued: 'Ожидает',
  running: 'Рендерится',
  succeeded: 'Готово',
  failed: 'Ошибка',
  cancelled: 'Отменено',
};

const PHASE_LABELS: Record<RenderQueueJob['phase'], string> = {
  waiting: 'В очереди',
  validating: 'Проверка входных данных',
  rendering: 'Сборка кадров и MP4',
  verifying: 'Проверка результата',
  complete: 'Файл проверен',
  failed: 'Рендер остановлен',
  cancelled: 'Операция отменена',
};

function sizeLabel(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
  return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

export function RenderQueuePanel({ variables, previewReviewed }: RenderQueuePanelProps) {
  const [capability, setCapability] = useState<RenderQueueCapability | null>(null);
  const [jobs, setJobs] = useState<RenderQueueJob[]>([]);
  const [audit, setAudit] = useState<RenderQueueAuditEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const [cancelReceipt, setCancelReceipt] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState('');
  const [auditUnavailable, setAuditUnavailable] = useState(false);
  const [checking, setChecking] = useState(true);
  const [revision, setRevision] = useState(0);
  const ready = capability?.ready && !connectionError && !checking;
  const cancelledJob = jobs.find(job => job.jobId === cancelReceipt);
  const cancelFeedback = cancelledJob && {
    queued: 'Запрос на отмену отправлен. Ожидаем подтверждения.',
    running: 'Запрос на отмену отправлен. Ожидаем подтверждения.',
    cancelled: 'Операция отменена. Частичный MP4 не сохраняется.',
    succeeded: 'Ролик уже готов. Можно сохранить MP4.',
    failed: 'Рендер завершился с ошибкой до отмены.',
  }[cancelledJob.state];

  function retry() {
    setChecking(true);
    setRevision(value => value + 1);
  }

  useEffect(() => {
    // Cancel the current read before a mutation. Only reads may be retried.
    if (busy) return;
    let active = true;
    let timer: number | undefined;
    let controller: AbortController | undefined;
    let resolved: RenderQueueCapability | undefined;
    async function poll() {
      const request = new AbortController();
      controller = request;
      const timeout = window.setTimeout(() => request.abort(), 10000);
      let delay = 1800;
      try {
        resolved ??= await getRenderQueueCapability(request.signal);
        if (!active) return;
        if (!resolved.ready) {
          setCapability(resolved);
          setJobs([]);
          setAudit([]);
          setConnectionError('');
          return;
        }
        const nextJobs = await listRenderQueueJobs(request.signal);
        if (!active) return;
        setCapability(resolved);
        setJobs(nextJobs);
        setConnectionError('');
        setChecking(false);
        const nextAudit = await listRenderQueueAudit(request.signal).catch(() => null);
        if (!active) return;
        setAuditUnavailable(nextAudit === null);
        setAudit(nextAudit ?? []);
      } catch {
        if (!active) return;
        resolved = undefined;
        setConnectionError('Нет связи с очередью. Повторим проверку автоматически.');
        delay = 5000;
      } finally {
        window.clearTimeout(timeout);
        if (active) setChecking(false);
      }
      if (active) timer = window.setTimeout(poll, delay);
    }
    void poll();
    return () => {
      active = false;
      controller?.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [busy, revision]);

  async function enqueue() {
    if (!ready || busy || queueFull || !variables || !previewReviewed) return;
    setBusy(true);
    setCancelReceipt(null);
    setFeedback('');
    try {
      const request: ReleaseRenderRequest = {
        schemaVersion: 'eclipse.release-render-request.v1',
        variables,
        review: { claimsReviewed: true, noSensitiveData: true, previewReviewed: true },
      };
      const approval = await approveRenderQueue(request);
      await submitRenderQueue(request, approval.approvalToken);
      setFeedback('Ролик добавлен в локальную очередь.');
    } catch (caught) {
      setFeedback(caught instanceof Error ? caught.message : 'Не удалось добавить рендер.');
    } finally {
      retry();
      setBusy(false);
    }
  }

  async function cancel(jobId: string) {
    if (!ready || busy) return;
    setBusy(true);
    setCancelReceipt(null);
    setFeedback('');
    try {
      const result = await cancelRenderQueue(jobId);
      setJobs(current => current.map(job => job.jobId === jobId ? result : job));
      setCancelReceipt(result.jobId);
    } catch (caught) {
      setFeedback(caught instanceof Error ? caught.message : 'Не удалось отменить операцию.');
    } finally {
      retry();
      setBusy(false);
    }
  }

  async function download(job: RenderQueueJob) {
    if (saving || !ready) return;
    setCancelReceipt(null);
    setFeedback('');
    setSaving(job.jobId);
    try {
      setFeedback(await downloadRenderQueueResult(job));
    } catch (caught) {
      setFeedback(caught instanceof Error ? caught.message : 'Не удалось сохранить MP4.');
    } finally {
      setSaving(null);
    }
  }

  const running = jobs.filter((job) => job.state === 'running').length;
  const queued = jobs.filter((job) => job.state === 'queued').length;
  const queueFull = running + queued >= 3;

  return (
    <section className="render-queue" aria-labelledby="render-queue-title">
      <header className="render-queue__header">
        <div>
          <p className="studio-eyebrow">LOCAL RENDER QUEUE</p>
          <h3 id="render-queue-title">Собрать проверенный MP4</h3>
          <p>Один рендер выполняется, ещё два могут ждать. Любую активную операцию можно отменить.</p>
        </div>
        <span className={ready ? 'render-queue__mode is-ready' : 'render-queue__mode'}>
          {checking ? 'Проверяем…' : connectionError ? 'Нет связи' : ready ? 'Локально готово' : 'Только предпросмотр'}
        </span>
      </header>

      {capability?.ready ? (
        <>
          <div className="render-queue__limits" aria-label="Пределы локального рендера">
            <span><b>{running}/1</b> выполняется</span>
            <span><b>{queued}/2</b> ожидает</span>
            <span><b>20 мин</b> тайм-аут</span>
            <span><b>512 МБ</b> максимум</span>
          </div>
          <button
            className="render-queue__enqueue"
            type="button"
            disabled={!ready || !variables || !previewReviewed || queueFull || busy}
            onClick={enqueue}
          >
            {busy ? 'Подождите…' : queueFull ? 'Очередь заполнена' : 'Добавить в очередь'}
          </button>
          {!previewReviewed && <p className="render-queue__hint">Сначала отметьте, что просмотрели макет пяти сцен.</p>}
          {jobs.some(job => job.state === 'succeeded') && (
            <p className="render-queue__hint">Сохраните готовый MP4 отдельно. Через час очередь может удалить временный файл.</p>
          )}

          <div className="render-queue__jobs" aria-label="Задачи рендера">
            {ready && jobs.length === 0 && <div className="render-queue__empty" role="status">Задач пока нет. Проверенный бриф можно отправить одной кнопкой.</div>}
            {jobs.map((job) => (
              <article key={job.jobId} className={`render-job is-${job.state}`}>
                <div className="render-job__state"><span aria-hidden="true" /><strong>{STATE_LABELS[job.state]}</strong><small>{job.format}</small></div>
                <div className="render-job__main">
                  <strong>{PHASE_LABELS[job.phase]}</strong>
                  <span>{job.result ? `${job.result.filename} · ${sizeLabel(job.result.sizeBytes)}` : `Операция ${job.jobId.slice(0, 8)}`}</span>
                </div>
                <div className="render-job__actions">
                  {(job.state === 'queued' || job.state === 'running') && (
                    <button type="button" disabled={busy || !ready || cancelReceipt === job.jobId} onClick={() => cancel(job.jobId)}>
                      {cancelReceipt === job.jobId ? 'Отменяем…' : 'Отменить'}
                    </button>
                  )}
                  {job.state === 'succeeded' && <button type="button" disabled={!ready || saving !== null} onClick={() => download(job)}>
                    {saving === job.jobId ? 'Сохранение…' : 'Сохранить MP4'}
                  </button>}
                </div>
              </article>
            ))}
          </div>

          <details className="render-queue__audit">
            <summary>Журнал операций без текста и локальных путей</summary>
            {auditUnavailable && <p role="status">Журнал временно недоступен. Задачи обновляются отдельно.</p>}
            <ol>
              {audit.slice(0, 12).map((event, index) => (
                <li key={`${event.timestamp}-${event.event}-${index}`}>
                  <time>{new Date(event.timestamp).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
                  <span>{event.event.replaceAll('_', ' ')}</span>
                  <code>{event.jobId?.slice(0, 8) ?? 'approval'}</code>
                </li>
              ))}
            </ol>
          </details>
        </>
      ) : capability && !connectionError && !checking ? (
        <div className="render-queue__offline" role="status">
          <strong>{capability.enabled ? 'Не удалось запустить локальный рендер' : 'Рендер выключен в этом режиме'}</strong>
          <span>{capability.enabled ? 'Проверьте установку видеостудии и повторите проверку.' :
            <>Откройте Eclipse Media через <code>Start-Eclipse-Media.ps1</code> для локальной сборки MP4.</>}</span>
        </div>
      ) : null}
      {(connectionError || capability?.ready === false) && (
        <button type="button" className="render-queue__enqueue" onClick={retry} disabled={checking || busy}>
          {checking ? 'Проверяем…' : 'Проверить ещё раз'}
        </button>
      )}
      <p className="render-queue__feedback" aria-live="polite">
        {checking ? 'Проверяем доступность локального рендера…' : connectionError ||
          (ready ? cancelFeedback || feedback || 'Локальная очередь готова. Публикация не запускается.' : '')}
      </p>
    </section>
  );
}
