import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { buildWebScenes } from '../web-scenes.mjs';

const studio = fileURLToPath(new URL('../public/studio/eclipse-release/', import.meta.url));

test('the browser preview contains all five authored scenes and only external scripts', () => {
  const { html, script } = buildWebScenes(studio);
  const preview = readFileSync(studio + 'preview.html', 'utf8');
  for (const page of [preview, html]) {
    assert.match(page, /<script\s+src=/);
    assert.doesNotMatch(page, /<script(?!\s+src=)|\son\w+=|javascript:/i);
  }
  assert.match(html, /integrity="sha384-[^"]+"/);
  assert.doesNotMatch(script, /\beval\(|new Function\b|innerHTML|https?:\/\//);
  const ids = ['signal', 'inputs', 'pipeline', 'quality', 'close'];
  assert.equal((html.match(/<template /g) ?? []).length, ids.length);
  for (const [index, id] of ids.entries()) {
    assert.ok(html.includes(`<template id="scene-${id}" data-start="${index * 3}" data-duration="3">`));
    assert.ok(html.includes(`data-composition-id="scene-${id}"`));
    assert.ok(script.includes(`window.__timelines['scene-${id}'] = tl`));
  }
});

test('web preview does not relax the production script policy', () => {
  const config = readFileSync(new URL('../nginx.conf', import.meta.url), 'utf8');
  const policies = [...config.matchAll(/script-src ([^;]+);/g)];
  assert.ok(policies.length >= 3);
  for (const [, policy] of policies) assert.equal(policy, "'self'");
});

test('stage selects the correct template, seeks within it and restarts the first scene', () => {
  const { html, script } = buildWebScenes(studio);
  const templates = Array.from(html.matchAll(/<template id="([^"]+)" data-start="(\d+)" data-duration="(\d+)">/g),
    ([, id, start, duration]) => ({ id, dataset: { start, duration }, content: { cloneNode: () => id } }));
  const stage = readFileSync(studio + 'web-stage.js', 'utf8');
  const frames = [];
  let current, killed = 0;
  const document = {
    querySelectorAll: () => templates,
    querySelector: () => ({ replaceChildren: id => { current = id; } }),
  };
  const gsap = { timeline: () => ({
    fromTo() {}, to() {}, set() {},
    time(seconds) { frames.push([current, seconds]); },
    kill() { killed++; },
  }) };
  const window = { gsap };
  runInNewContext(script + stage, { document, gsap, window });
  assert.equal(window.releasePreview.duration, 15);
  for (const second of [2, 3, 7, 10, 14, 0]) window.releasePreview.seek(second);
  assert.deepEqual(frames, [
    ['scene-signal', 1.4], ['scene-signal', 2], ['scene-inputs', 0],
    ['scene-pipeline', 1], ['scene-quality', 1], ['scene-close', 2], ['scene-signal', 0],
  ]);
  assert.equal(killed, 5);
  const missingDependency = {};
  runInNewContext(stage, { window: missingDependency });
  assert.equal(missingDependency.releasePreview, undefined);
});
