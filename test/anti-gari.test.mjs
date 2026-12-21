import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SETTINGS_DEFAULTS, validateAll, loadSettings, saveSettings } from '../src/core/storage.js';
import { captureAndLock } from '../src/main/anti-gari.js';

const defaults = SETTINGS_DEFAULTS.antiGari;
test('Anti Gari is opt-in and rejects invalid settings', () => {
  assert.equal(defaults.enabled, false);
  for (const words of [[], [''], ['ـ!'], ['a'.repeat(65)], [null], Array(33).fill('a')]) {
    assert.throws(() => validateAll({ ...SETTINGS_DEFAULTS, antiGari: { ...defaults, enabled: true, words } }));
  }
});

test('native matching without permission prompts or keyboard access', { skip: process.platform !== 'darwin' }, () => {
  function check(options, yes, no) {
    const config = { ...defaults, words: ['شیرینی', 'book', 'کیف'], ...options };
    const input = [JSON.stringify(config), ...yes, ...no, ''].join('\n');
    const output = execFileSync('swift', ['native/macos/anti-gari.swift', '--test'], { input, encoding: 'utf8' });
    assert.deepEqual(output.trim().split('\n'), [...yes.map(() => 'match'), ...no.map(() => 'none')]);
  }
  const variants = [];
  for (const word of ['شیرینی', 'شيريني']) {
    for (const gap of [' ', '‌', '  ']) {
      for (let mask = 0; mask < 32; mask++) {
        variants.push([...word].map((c, i) => c + (mask & (1 << i) ? gap : '')).join(''));
      }
    }
  }
  check({}, [...variants, 'شِــی.ر.ی.ن.ی', 'شیییرییینی', 'advdkd', 'كيف', 'BOOK', 'boook', 'شیرینی بده'],
    ['شیرین', 'شیرنی', 'bok', 'sho', 'shirini', 'book'.slice(0, 3)]);
  // The native test driver sends one character per event, including Backspace.
  check({}, [
    'شیرین\bنی', 'شیرین\x7fنی', 'شیرخط\b\bینی', 'شیر \bینی', 'شیر.\bینی',
    'شیر\u200c\bینی', 'شیرر\bینی', 'advdx\bkd', 'boox\bk',
    'شیر' + 'x'.repeat(64) + '\b'.repeat(64) + 'ینی',
  ], [
    'شیرین\bی', 'شیرین\b\bنی', 'شیر\t\bینی', 'شیر\bینی', 'boo\bk',
    'شیر' + 'x'.repeat(65) + '\b'.repeat(65) + 'ینی',
  ]);
  check({ words: ['پدر'] }, ['پدر', 'mnv'], ['nv']);
  check({ words: ['گربه'] }, ["'vfi", 'گربه'], ['vfi']);
  check({ typo: true, finglish: true }, ['shirini', 'sheerini', 'شیرنی', 'شیبینی', 'شیرزینی'], ['شیرین', 'شین']);
  check({ spaces: false, layout: false, punctuation: false, repeats: false }, ['شیرینی'],
    ['advdkd', 'شیر ینی', 'شی.رینی', 'شیییرییینی']);
});

test('one camera image and one screen image before one lock, even on failure', async () => {
  const calls = [];
  await captureAndLock({
    options: { camera: true, screen: true },
    camera() { calls.push('camera'); throw new Error('denied'); },
    screen() { calls.push('screen'); },
    lock() { calls.push('lock'); },
    report(failed) { assert.deepEqual(failed, ['camera']); },
    timeout: 100,
  });
  assert.deepEqual(calls, ['camera', 'screen', 'lock']);
});

test('an unresponsive camera cannot prevent lock', async () => {
  let locks = 0;
  await captureAndLock({
    options: { camera: true, screen: false },
    camera: () => new Promise(() => {}), screen() {}, lock() { locks++; }, timeout: 5, report() {},
  });
  assert.equal(locks, 1);
});

test('older settings keep keywords and start with both captures off', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'anti-gari-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'settings.json');
  const { camera, screen, ...legacy } = defaults;
  assert.equal(camera, false);
  assert.equal(screen, false);
  const old = { ...legacy, enabled: true, words: ['شیرینی'] };
  await writeFile(file, JSON.stringify({ antiGari: old }));
  const loaded = await loadSettings(file);
  assert.equal(loaded.warning, null);
  assert.deepEqual(loaded.settings.antiGari, { ...old, camera: false, screen: false });
  for (const key of ['screen', 'camera']) {
    const antiGari = { ...loaded.settings.antiGari, [key]: true };
    await saveSettings(file, { antiGari });
    assert.deepEqual((await loadSettings(file)).settings.antiGari, antiGari);
    assert.throws(() => validateAll({ ...SETTINGS_DEFAULTS, antiGari: { ...antiGari, [key]: 'yes' } }));
  }
});

for (const camera of [false, true]) {
  for (const screen of [false, true]) {
    test(`one lock with camera=${camera}, screen=${screen}`, async () => {
      const calls = [];
      let failures;
      const response = captureAndLock({
        options: { camera, screen },
        camera() { calls.push('camera'); },
        screen() { calls.push('screen'); throw new Error('denied'); },
        lock() { calls.push('lock'); },
        timeout: 100,
        report(failed) { failures = failed; },
      });
      if (!camera && !screen) assert.deepEqual(calls, ['lock']);
      await response;
      assert.deepEqual(calls, [...(camera ? ['camera'] : []), ...(screen ? ['screen'] : []), 'lock']);
      assert.deepEqual(failures, screen ? ['screen'] : camera ? [] : undefined);
    });
  }
}
