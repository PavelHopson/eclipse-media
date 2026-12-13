import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  cancelRenderQueue, downloadRenderQueueResult, getRenderQueueCapability,
  listRenderQueueAudit, listRenderQueueJobs, submitRenderQueue,
} from '../src/api/media.ts';

const { AbortController, Response } = globalThis;

const job = {
  state: 'succeeded', jobId: '0123456789abcdef'.repeat(2),
  result: { filename: 'eclipse-release-square-01234567.mp4', sizeBytes: 3,
    sha256: createHash('sha256').update('abc').digest('hex') },
};

test('a late cancellation returns the completed job and rejects an unrelated receipt', async t => {
  const original = globalThis.fetch;
  t.after(() => { delete globalThis.window; globalThis.fetch = original; });
  globalThis.window = {};
  const completed = { ...job, format: '1:1', phase: 'complete' };
  globalThis.fetch = async (_url, init) => {
    assert.equal(init.method, 'DELETE');
    return Response.json({ ok: true, data: completed });
  };
  assert.deepEqual(await cancelRenderQueue(job.jobId), completed);
  await assert.rejects(cancelRenderQueue('f'.repeat(32)), /Отмена не подтверждена/);
});

test('a dropped render submission is never replayed', async t => {
  const original = globalThis.fetch;
  t.after(() => { delete globalThis.window; globalThis.fetch = original; });
  globalThis.window = {};
  let attempts = 0;
  globalThis.fetch = async () => { attempts++; throw new TypeError('network failure'); };
  await assert.rejects(submitRenderQueue({}, 'test'), /Проверьте очередь/);
  assert.equal(attempts, 1);
});

test('invalid queue snapshots do not pass for an empty or ready queue', async t => {
  const original = globalThis.fetch;
  t.after(() => { delete globalThis.window; globalThis.fetch = original; });
  globalThis.window = {};
  const controller = new AbortController();
  globalThis.fetch = async (_url, init) => {
    assert.equal(init.signal, controller.signal);
    assert.equal(init.cache, 'no-store');
    return Response.json({ ok: true, data: { ready: true, enabled: false, mode: 'preview-only' } });
  };
  await assert.rejects(getRenderQueueCapability(controller.signal), /режим рендера/);
  globalThis.fetch = async () => Response.json({ ok: true, data: [{ ...job, format: '1:1', phase: 'cancelled' }] });
  await assert.rejects(listRenderQueueJobs(), /список задач/);
  await assert.rejects(listRenderQueueAudit(), /Журнал/);
  globalThis.fetch = async () => Response.json({ ok: false, data: [] });
  await assert.rejects(listRenderQueueJobs(), /список задач/);
});

test('only a verified render is handed to the browser, without claiming it was saved', async t => {
  let downloads = 0;
  const original = globalThis.fetch;
  t.after(() => { delete globalThis.window; delete globalThis.document; globalThis.fetch = original; });
  globalThis.window = { setTimeout: fn => fn() };
  globalThis.document = { createElement: () => ({ click: () => downloads++ }) };
  globalThis.fetch = async () => new Response('ab');
  await assert.rejects(downloadRenderQueueResult(job), /Размер/);
  globalThis.fetch = async () => new Response('abx');
  await assert.rejects(downloadRenderQueueResult(job), /сумма/);
  assert.equal(downloads, 0);
  globalThis.fetch = async () => new Response('abc');
  assert.match(await downloadRenderQueueResult(job), /передан браузеру/);
  assert.equal(downloads, 1);
});

test('desktop sends a fixed job ID and integrity data, respects cancellation and rejects unrelated filenames', async t => {
  const calls = [];
  t.after(() => { delete globalThis.window; });
  globalThis.window = { __TAURI__: { core: { invoke: async (name, args) => {
    calls.push({ name, args });
    return { saved: calls.length > 1, filename: 'Результат.mp4' };
  } } } };
  await assert.rejects(downloadRenderQueueResult({ ...job, result: { ...job.result, filename: '../other.mp4' } }));
  assert.match(await downloadRenderQueueResult(job), /отменено/);
  assert.match(await downloadRenderQueueResult(job), /Результат\.mp4/);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].name, 'save_completed_file');
  assert.deepEqual(calls[0].args.render, { sizeBytes: 3, sha256: job.result.sha256 });
  assert.equal(calls[0].args.jobId, job.jobId);
});
