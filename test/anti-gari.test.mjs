import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { SETTINGS_DEFAULTS, validateAll } from '../src/core/storage.js';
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
  check({ words: ['پدر'] }, ['پدر', 'mnv'], ['nv']);
  check({ words: ['گربه'] }, ["'vfi", 'گربه'], ['vfi']);
  check({ typo: true, finglish: true }, ['shirini', 'sheerini', 'شیرنی', 'شیبینی', 'شیرزینی'], ['شیرین', 'شین']);
  check({ spaces: false, layout: false, punctuation: false, repeats: false }, ['شیرینی'],
    ['advdkd', 'شیر ینی', 'شی.رینی', 'شیییرییینی']);
});

test('one camera image and one screen image before one lock, even on failure', async () => {
  const calls = [];
  await captureAndLock({
    camera() { calls.push('camera'); throw new Error('denied'); },
    screen() { calls.push('screen'); },
    lock() { calls.push('lock'); },
    report(results) { assert.deepEqual(results.map(r => r.status), ['rejected', 'fulfilled']); },
    timeout: 100,
  });
  assert.deepEqual(calls, ['camera', 'screen', 'lock']);
});

test('an unresponsive camera cannot prevent lock', async () => {
  let locks = 0;
  await captureAndLock({
    camera: () => new Promise(() => {}), screen() {}, lock() { locks++; }, timeout: 5, report() {},
  });
  assert.equal(locks, 1);
});
