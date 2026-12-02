import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aliasInput, isUemoaPhone, normalizeUsername, usernameError, waveLink } from './validate.js';

test('numéros UEMOA', () => {
  assert.equal(isUemoaPhone('+2250700000001'), true);
  assert.equal(isUemoaPhone('+221771234567'), true);
  assert.equal(isUemoaPhone('+22507000'), false);
  assert.equal(isUemoaPhone('+33612345678'), false);
  assert.equal(isUemoaPhone('2250700000001'), false);
});

test('pseudos', () => {
  assert.equal(usernameError(normalizeUsername('@Aminata.K')), null);
  assert.notEqual(usernameError('ab'), null);
  assert.notEqual(usernameError('.aminata'), null);
  assert.notEqual(usernameError('teliyaa'), null);
  assert.notEqual(usernameError('wave.officiel'), null);
});

test('alias', () => {
  assert.deepEqual(aliasInput({ provider_id: 'wave', alias_type: 'phone', value: '+2250700000001' }), {
    provider_id: 'wave',
    alias_type: 'phone',
    value: '+2250700000001',
    label: null,
    name: null,
    account_phone: null,
    account_phone_visible: false,
    pay_link: null,
    is_primary: false,
    visible: true
  });
  assert.throws(() => aliasInput({ provider_id: 'wave', alias_type: 'phone', value: '0700' }));
  assert.throws(() => aliasInput({ provider_id: 'Wave!', alias_type: 'address', value: 'abcd-1234' }));
  assert.equal(aliasInput({ provider_id: 'bank', alias_type: 'address', value: 'abcd-1234', label: 'SIB' }).label, 'SIB');
});

test('lien Wave', () => {
  assert.equal(waveLink(''), null);
  assert.equal(waveLink('M_ci_abc123'), 'https://pay.wave.com/m/M_ci_abc123/c/ci/');
  assert.equal(waveLink('M_ci__ZA2bXzEESsZ'), 'https://pay.wave.com/m/M_ci__ZA2bXzEESsZ/c/ci/');
  assert.equal(waveLink('https://pay.wave.com/m/M_ci__ZA2bXzEESsZ/c/ci/'), 'https://pay.wave.com/m/M_ci__ZA2bXzEESsZ/c/ci/');
  assert.equal(waveLink('pay.wave.com/m/M_ci_abc123/c/ci/'), 'https://pay.wave.com/m/M_ci_abc123/c/ci/');
  assert.equal(waveLink('https://code.qr.wave.com/xYz123'), 'https://code.qr.wave.com/xYz123');
  assert.equal(waveLink('https://qr.wave.com/wS4w6TFd00zH'), 'https://qr.wave.com/wS4w6TFd00zH');
  assert.throws(() => waveLink('https://pay.wave.com.evil.io/m/x'));
  assert.throws(() => waveLink('https://evil.io/pay.wave.com'));
  // Le lien Wave n'est gardé que sur un compte Wave
  assert.equal(aliasInput({ provider_id: 'orange-money', alias_type: 'phone', value: '+2250700000001', pay_link: 'M_ci_abc' }).pay_link, null);
});
