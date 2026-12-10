import assert from 'node:assert/strict';
import { test } from 'node:test';
import { subnetOf } from './http.js';

test('réseau d’une adresse IP', () => {
  // Les adresses de l'attaque (185.228.3.92 à .99) tombent dans le même réseau
  assert.equal(subnetOf('185.228.3.92'), '185.228.3.0/24');
  assert.equal(subnetOf('185.228.3.99'), '185.228.3.0/24');
  assert.equal(subnetOf('::ffff:10.0.0.7'), '10.0.0.0/24');
  assert.equal(subnetOf('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
  assert.equal(subnetOf('2001:0db8:0001:0002:0:0:0:9'), '2001:db8:1:2::/64');
  assert.equal(subnetOf('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(subnetOf('::1'), '0:0:0:0::/64');
  assert.equal(subnetOf(''), 'inconnue');
  assert.equal(subnetOf('inconnue'), 'inconnue');
});
