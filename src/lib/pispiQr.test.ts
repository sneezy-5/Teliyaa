import { describe, expect, it } from 'vitest';
import { buildPispiQr, countryFromPhone, crc16, isPaymentAddress, readPispiQr } from './pispiQr';

const ADDR = '341c3e1b-5b2a-4f4e-9c1d-2a7b8e9f0a12';

describe('QR PI-SPI', () => {
  it('CRC16-CCITT-FALSE : valeur de référence', () => {
    // Vecteur standard du CRC-16/CCITT-FALSE
    expect(crc16('123456789')).toBe('29B1');
  });

  it('construit un QR de transfert sans montant', () => {
    const qr = buildPispiQr({ address: ADDR.toUpperCase(), country: 'ci' });
    expect(qr.startsWith('000201' + '3656' +'0012int.bceao.pi' + '0136' + ADDR)).toBe(true);
    expect(qr).toContain('52040000' + '5303952' + '5802CI' + '5901X' + '6001X' + '6207' + '1103731' + '6304');
    expect(readPispiQr(qr)?.amount).toBeNull();
    expect(crc16(qr.slice(0, -4))).toBe(qr.slice(-4));
  });

  it('ajoute montant, référence et canal marchand', () => {
    const qr = buildPispiQr({ address: ADDR, country: 'SN', amount: 5000, reference: 'Menu du jour', channel: '000' });
    expect(qr).toContain('54045000');
    expect(qr).toContain('0512Menu du jour');
    expect(qr).toContain('1103000');
    expect(readPispiQr(qr)).toEqual({ address: ADDR, country: 'SN', amount: 5000, reference: 'Menu du jour', channel: '000' });
  });

  it('refuse un numéro de téléphone, un montant à virgule, un pays hors UEMOA', () => {
    expect(() => buildPispiQr({ address: '+2250701020304', country: 'CI' })).toThrow();
    expect(() => buildPispiQr({ address: ADDR, country: 'CI', amount: 10.5 })).toThrow();
    expect(() => buildPispiQr({ address: ADDR, country: 'FR' })).toThrow();
  });

  it('rejette un QR dont le CRC est faux', () => {
    const qr = buildPispiQr({ address: ADDR, country: 'CI' });
    expect(readPispiQr(qr.slice(0, -1) + (qr.endsWith('0') ? '1' : '0'))).toBeNull();
  });

  it('pays à partir du numéro, adresse de paiement', () => {
    expect(countryFromPhone('+221771234567')).toBe('SN');
    expect(countryFromPhone('+33600000000')).toBe('CI');
    expect(isPaymentAddress(ADDR)).toBe(true);
    expect(isPaymentAddress('wave-perso')).toBe(false);
  });
});
