import { AppLauncher } from '@capacitor/app-launcher';
import { Capacitor } from '@capacitor/core';
import type { Provider } from './providers';

/**
 * - opened : l'app elle-même s'est ouverte (app Teliyaa installée)
 * - store : on a ouvert la fiche de l'app dans le Play Store / l'App Store (bouton « Ouvrir »)
 * - unsupported : rien n'a pu être ouvert ici (ordinateur…), l'alias est seulement copié
 */
export type OpenResult = 'opened' | 'store' | 'unsupported';

/**
 * On ne peut pas remplir le transfert à la place de l'app, mais on peut l'OUVRIR
 * (l'alias a été copié juste avant).
 *
 * - App Teliyaa installée (Capacitor) : Android lance l'app directement par son nom de paquet ;
 *   iPhone par son lien d'ouverture (iosScheme).
 * - Navigateur : impossible d'ouvrir directement Wave, Orange Money… On ouvre donc leur fiche dans le
 *   store du téléphone : un toucher sur « Ouvrir » et on y est (ou « Installer » si on ne l'a pas).
 */
export async function openProviderApp(provider: Provider, userAgent = navigator.userAgent): Promise<OpenResult> {
  if (Capacitor.isNativePlatform()) {
    const android = Capacitor.getPlatform() === 'android';
    const target = android ? provider.androidPackage : provider.iosScheme;
    if (target && (await launch(target))) return 'opened';
    // App absente : on ouvre la fiche dans l'app Play Store / App Store, SANS quitter Teliyaa
    // (window.location chargerait la page du store à l'intérieur de Teliyaa).
    const stores = android
      ? [provider.androidPackage && `market://details?id=${provider.androidPackage}`, provider.playStoreUrl]
      : [provider.appStoreUrl];
    for (const url of stores) if (url && (await launch(url))) return 'store';
    return 'unsupported';
  }

  const url = providerOpenUrl(provider, userAgent);
  if (!url) return 'unsupported';
  window.location.href = url;
  return 'store';
}

/**
 * Ouvre un lien de paiement (ex. lien marchand Wave) : le téléphone le donne à l'app concernée si elle est installée,
 * sinon il s'ouvre dans le navigateur. Jamais à l'intérieur de Teliyaa.
 */
export async function openPayLink(url: string): Promise<void> {
  if (Capacitor.isNativePlatform() && (await launch(url))) return;
  window.location.href = url;
}

/** Ouvre une app (nom de paquet Android, lien d'app iPhone) ou un lien externe ; false si rien ne s'ouvre. */
async function launch(url: string): Promise<boolean> {
  try {
    return (await AppLauncher.openUrl({ url })).completed;
  } catch {
    return false;
  }
}

/** Lien du store selon le téléphone (null sur ordinateur, ou si l'app n'y est pas connue). */
export function providerOpenUrl(provider: Provider, userAgent: string): string | null {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return provider.iosScheme ?? provider.appStoreUrl ?? null;
  if (/Android/i.test(userAgent)) return provider.playStoreUrl ?? null;
  return null;
}
