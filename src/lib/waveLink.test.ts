import { describe, expect, it } from 'vitest';
import { parseWaveLink, waveLinkKind } from './waveLink';

describe('lien Wave', () => {
  it('accepte un code marchand, un lien marchand et un QR perso', () => {
    expect(parseWaveLink('')).toEqual({ link: null });
    expect(parseWaveLink('M_ci_abc123')).toEqual({ link: 'https://pay.wave.com/m/M_ci_abc123/c/ci/' });
    // Vrai lien marchand Wave (Côte d'Ivoire)
    expect(parseWaveLink('https://pay.wave.com/m/M_ci__ZA2bXzEESsZ/c/ci/')).toEqual({ link: 'https://pay.wave.com/m/M_ci__ZA2bXzEESsZ/c/ci/' });
    expect(parseWaveLink('M_ci__ZA2bXzEESsZ')).toEqual({ link: 'https://pay.wave.com/m/M_ci__ZA2bXzEESsZ/c/ci/' });
    expect(parseWaveLink(' pay.wave.com/m/M_ci_abc123/c/ci/ ')).toEqual({ link: 'https://pay.wave.com/m/M_ci_abc123/c/ci/' });
    expect(parseWaveLink('https://code.qr.wave.com/xYz123')).toEqual({ link: 'https://code.qr.wave.com/xYz123' });
    // Carte Wave d'un client
    expect(parseWaveLink('https://qr.wave.com/wS4w6TFd00zH')).toEqual({ link: 'https://qr.wave.com/wS4w6TFd00zH' });
    expect(waveLinkKind('https://qr.wave.com/wS4w6TFd00zH')).toBe('qr');
  });

  it('refuse les autres sites, même déguisés', () => {
    expect('error' in parseWaveLink('https://pay.wave.com.evil.io/m/x')).toBe(true);
    expect('error' in parseWaveLink('https://evil.io/pay.wave.com')).toBe(true);
  });

  it('distingue le marchand (ouvrable) du QR perso', () => {
    expect(waveLinkKind('https://pay.wave.com/m/M_ci_abc123')).toBe('merchant');
    expect(waveLinkKind('https://code.qr.wave.com/xYz123')).toBe('qr');
    expect(waveLinkKind(null)).toBeNull();
  });
});
