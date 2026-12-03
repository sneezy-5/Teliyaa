<script setup lang="ts">
import QRCode from 'qrcode';
import { computed, onMounted, ref, watch, watchEffect } from 'vue';
import Icon from '../components/Icon.vue';
import TopBar from '../components/TopBar.vue';
import { api } from '../lib/api';
import { formatAmount, parseAmount } from '../lib/format';
import { copyText, payLink, prettyLink, shareText } from '../lib/links';
import { buildPispiQr, countryFromPhone, isPaymentAddress } from '../lib/pispiQr';
import { POSTER_APPS, posterPng, shareOrSavePng } from '../lib/poster';
import { aliasDisplayName, getProvider } from '../lib/providers';
import { waveLinkKind } from '../lib/waveLink';
import { session } from '../lib/session';
import { toast } from '../lib/toast';
import type { Alias } from '../lib/types';

/**
 * Mon commerce : pourquoi Teliyaa vaut le coup pour encaisser, puis l'affiche de comptoir
 * (un QR pour toutes les apps, montant fixe facultatif) à imprimer ou à partager en image.
 */
const profile = computed(() => session.profile);
const logoUrl = `${import.meta.env.BASE_URL}icone-512.png`;

// Le nom sur l'affiche est retenu sur ce téléphone (ex. « Maquis Chez Awa »)
const NAME_KEY = 'teliyaa-shop-name';
function readName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}
const shopName = ref(readName() || profile.value?.full_name || '');
watch(shopName, (v) => {
  try {
    localStorage.setItem(NAME_KEY, v.trim());
  } catch {
    /* stockage indisponible */
  }
});

const amountText = ref('');
const note = ref('');
const amount = computed(() => parseAmount(amountText.value));
const amountError = computed(() => (amountText.value.trim() && !amount.value ? 'Montant invalide : écris seulement des chiffres, ex. 2 500.' : null));
// Mes comptes (déclarés AVANT le QR : le calcul du QR les lit dès l'ouverture de la page)
const aliases = ref<Alias[] | null>(null);
const link = computed(() => payLink(profile.value?.username ?? '', amount.value, note.value));
/** Lien Wave (marchand ou QR perso) d'un compte Wave visible : 2e QR « Avec Wave » sur l'affiche */
const waveLink = computed(() => (aliases.value ?? []).find((a) => a.visible && a.provider_id === 'wave' && waveLinkKind(a.pay_link))?.pay_link ?? null);

/**
 * QR officiel PI-SPI : scanné directement par l'app de toute banque ou wallet (adresse + montant remplis).
 * Possible seulement avec une adresse de paiement PI-SPI (36 caractères) parmi mes comptes visibles.
 */
const addresses = computed(() =>
  (aliases.value ?? []).filter((a) => a.visible && a.alias_type === 'address' && isPaymentAddress(a.value)).sort((a, b) => Number(b.is_primary) - Number(a.is_primary))
);
const addressId = ref<string | null>(null);
/**
 * PI-SPI ne fait pas les transferts dans le même opérateur : les clients de l'opérateur qui reçoit seront refusés.
 * Par défaut on préfère donc une banque, puis un compte Wave s'il a son QR Wave à côté.
 */
const chosenAddress = computed(
  () =>
    addresses.value.find((a) => a.id === addressId.value) ??
    addresses.value.find((a) => getProvider(a.provider_id).kind !== 'wallet') ??
    (waveLink.value ? addresses.value.find((a) => a.provider_id === 'wave') : null) ??
    addresses.value[0] ??
    null
);
/** Opérateur dont les clients ne pourront pas payer avec le QR officiel (null = tout le monde peut) */
const blockedName = computed(() => {
  const a = chosenAddress.value;
  if (!official.value || !a || getProvider(a.provider_id).kind !== 'wallet') return null;
  if (a.provider_id === 'wave' && waveLink.value) return null;
  return getProvider(a.provider_id).name;
});
const qrMode = ref<'pispi' | 'link'>('pispi');
const officialText = computed(() => {
  if (qrMode.value !== 'pispi' || !chosenAddress.value) return null;
  try {
    return buildPispiQr({
      address: chosenAddress.value.value,
      country: countryFromPhone(profile.value?.phone),
      amount: amount.value,
      reference: note.value,
      channel: '000'
    });
  } catch {
    return null;
  }
});
const official = computed(() => Boolean(officialText.value));

const waveQr = ref<string | null>(null);
watchEffect(async (onCleanup) => {
  let alive = true;
  onCleanup(() => (alive = false));
  const value = waveLink.value;
  if (!value) return (waveQr.value = null);
  try {
    const url = await QRCode.toDataURL(value, { margin: 1, width: 480, color: { dark: '#111827', light: '#FFFFFF' } });
    if (alive) waveQr.value = url;
  } catch {
    if (alive) waveQr.value = null;
  }
});

const qr = ref<string | null>(null);
watchEffect(async (onCleanup) => {
  let alive = true;
  onCleanup(() => (alive = false));
  const value = officialText.value ?? link.value;
  try {
    const url = await QRCode.toDataURL(value, { margin: 1, width: 480, color: { dark: '#111827', light: '#FFFFFF' } });
    if (alive) qr.value = url;
  } catch {
    if (alive) qr.value = null;
  }
});

// Sans compte visible, l'affiche ne sert à rien : on prévient
const visibleCount = computed(() => aliases.value?.filter((a) => a.visible).length ?? 0);
onMounted(() => {
  api.listMyAliases().then((l) => (aliases.value = l)).catch(() => (aliases.value = []));
});

const busy = ref(false);
async function saveImage() {
  if (!profile.value) return;
  busy.value = true;
  try {
    const png = await posterPng({
      name: shopName.value.trim(),
      link: link.value,
      amount: amount.value,
      note: note.value.trim(),
      qrText: officialText.value ?? undefined,
      official: official.value,
      waveQrText: waveLink.value ?? undefined,
      notWith: blockedName.value ?? undefined
    });
    const how = await shareOrSavePng(png, `${profile.value.username}-affiche.png`, 'Payez-moi avec Wave, Orange Money, MTN ou Moov :');
    if (how === 'saved') toast('Affiche enregistrée');
  } catch (e) {
    toast((e as Error).message || 'Image impossible');
  } finally {
    busy.value = false;
  }
}

const print = () => window.print();
const share = () =>
  shareText(
    amount.value ? `Pour me payer ${formatAmount(amount.value)}${note.value.trim() ? ` (${note.value.trim()})` : ''} :` : 'Pour me payer (Wave, Orange Money, MTN, Moov…) :',
    link.value
  );
const copyLink = async () => toast((await copyText(link.value)) ? 'Lien copié' : 'Copie impossible');
</script>

<template>
  <main v-if="profile" class="page">
    <TopBar title="Mon commerce" back="/" />

    <!-- La plus-value, en clair -->
    <section class="stack">
      <h2 class="h1">Encaisse tous tes clients avec un seul QR</h2>
      <ul class="why-list">
        <li>
          <span class="badge-ico"><Icon name="qr" :size="18" /></span>
          <span><strong>Un QR pour toutes les apps</strong><span class="muted">Wave, Orange Money, MTN MoMo, Moov Money ou banque : le client paie avec la sienne.</span></span>
        </li>
        <li>
          <span class="badge-ico"><Icon name="lock" :size="18" /></span>
          <span><strong>L'argent arrive directement chez toi</strong><span class="muted">Sur ton compte Wave, Orange… Teliyaa ne garde rien et ne touche jamais à ton argent.</span></span>
        </li>
        <li>
          <span class="badge-ico"><Icon name="check" :size="18" /></span>
          <span><strong>0 F de commission Teliyaa</strong><span class="muted">Pas de terminal à acheter, pas d'abonnement. Une affiche suffit.</span></span>
        </li>
        <li>
          <span class="badge-ico"><Icon name="store" :size="18" /></span>
          <span><strong>Prix fixe si tu veux</strong><span class="muted">Le client voit le montant avant de payer : moins d'erreurs, moins de discussions.</span></span>
        </li>
      </ul>
      <div class="compare">
        <div class="before">
          <h3>Sans Teliyaa</h3>
          <span>« C'est quoi ton numéro Wave ? »</span>
          <span>Un QR différent par opérateur</span>
          <span>Erreurs de numéro ou de montant</span>
        </div>
        <div class="after">
          <h3>Avec Teliyaa</h3>
          <span>Une seule affiche au comptoir</span>
          <span>Le client choisit son app</span>
          <span>Le montant est déjà affiché</span>
        </div>
      </div>
    </section>

    <!-- Ce qui empêcherait l'affiche de marcher -->
    <RouterLink v-if="aliases && visibleCount === 0" to="/aliases/new" class="note warn">
      <Icon name="alert" />
      <span><strong>Ajoute d'abord un compte visible</strong> (Wave, Orange Money…) : sinon tes clients n'auront rien pour payer.</span>
    </RouterLink>
    <RouterLink v-if="profile.visibility === 'private'" to="/profile/visibility" class="note warn">
      <Icon name="lock" />
      <span><strong>Ton profil est privé</strong> : tes clients ne pourront pas ouvrir ta page. Passe-le à « Tout le monde » pour encaisser.</span>
    </RouterLink>

    <div class="section-head"><h2>Ton affiche de comptoir</h2></div>
    <label class="field">
      <span>Nom sur l'affiche</span>
      <input v-model="shopName" maxlength="40" placeholder="ex. Maquis Chez Awa" />
    </label>
    <div class="grid2">
      <label class="field">
        <span>Prix fixe <span class="muted">(facultatif)</span></span>
        <input v-model="amountText" inputmode="numeric" placeholder="ex. 2 500" />
      </label>
      <label class="field">
        <span>Pour quoi ? <span class="muted">(facultatif)</span></span>
        <input v-model="note" maxlength="60" placeholder="ex. Menu du jour" />
      </label>
    </div>
    <p v-if="amountError" class="error">{{ amountError }}</p>
    <small v-else class="muted">Sans prix, le client tape le montant lui-même. Avec un prix, fais une affiche par article ou par formule.</small>

    <!-- Quel QR sur l'affiche -->
    <div class="field">
      <span>QR de l'affiche</span>
      <div class="grid2">
        <button type="button" :class="['btn', { secondary: qrMode !== 'pispi' }]" @click="qrMode = 'pispi'">QR officiel PI-SPI</button>
        <button type="button" :class="['btn', { secondary: qrMode !== 'link' }]" @click="qrMode = 'link'">Lien Teliyaa</button>
      </div>
    </div>
    <template v-if="qrMode === 'pispi'">
      <RouterLink v-if="aliases && addresses.length === 0" to="/aliases/new" class="note info">
        <Icon name="qr" />
        <span>
          <strong>Ajoute ton adresse de paiement PI-SPI</strong> (36 caractères, ex. 3f2a9c1e-…), à copier dans ton app bancaire ou ton wallet,
          rubrique PI-SPI. Le QR officiel sera alors scanné par toutes les apps, avec le montant déjà rempli.
        </span>
      </RouterLink>
      <template v-else-if="addresses.length">
        <label v-if="addresses.length > 1" class="field">
          <span>Compte qui reçoit</span>
          <select :value="chosenAddress?.id" @change="addressId = ($event.target as HTMLSelectElement).value">
            <option v-for="a in addresses" :key="a.id" :value="a.id">{{ aliasDisplayName(a) }}</option>
          </select>
        </label>
        <component
          :is="chosenAddress?.provider_id === 'wave' ? 'RouterLink' : 'div'"
          v-if="blockedName && chosenAddress"
          :to="`/aliases/${chosenAddress.id}`"
          class="note warn"
        >
          <Icon name="alert" />
          <span>
            <strong>Tes clients {{ blockedName }} ne pourront pas payer avec ce QR</strong> : il mène à ton compte {{ blockedName }}, et PI-SPI ne fait
            pas les transferts dans le même opérateur.
            <template v-if="chosenAddress.provider_id === 'wave'">Ajoute ton code marchand Wave à ce compte (un 2e QR « Avec Wave » apparaîtra).</template>
            <template v-if="addresses.length > 1"> Tu peux aussi choisir un autre compte qui reçoit, idéalement une banque.</template>
            <template v-else> Une adresse de paiement bancaire évite ce problème.</template>
          </span>
        </component>
        <small class="muted">
          Le client scanne avec l'app de sa banque ou son wallet : ton adresse{{ amount ? ' et le montant sont' : ' est' }} déjà rempli{{ amount ? 's' : 'e' }}.
          Teste-le une fois avec ton propre téléphone avant d'imprimer.
        </small>
      </template>
    </template>
    <small v-else class="muted">Le lien s'ouvre avec n'importe quel appareil photo et montre tous tes comptes.</small>

    <!-- Aperçu (c'est aussi ce qui s'imprime) -->
    <div class="poster" aria-label="Aperçu de l'affiche">
      <div class="poster-inner">
        <span class="poster-brand"><img :src="logoUrl" alt="" width="22" height="22" /> Teliyaa</span>
        <strong class="poster-name">{{ shopName.trim() || profile.full_name }}</strong>
        <span class="muted">{{ official ? 'Scanne avec ton app de paiement' : 'Scanne pour me payer' }}</span>
        <div v-if="waveQr && qr" style="display: flex; gap: 12px; justify-content: center; text-align: center">
          <span style="display: grid; gap: 4px">
            <img :src="waveQr" alt="QR Wave" class="poster-qr" width="140" height="140" style="width: 140px; height: 140px" />
            <strong style="color: #0b6fc2">Avec Wave</strong>
          </span>
          <span style="display: grid; gap: 4px">
            <img :src="qr" alt="QR code de paiement" class="poster-qr" width="140" height="140" style="width: 140px; height: 140px" />
            <strong style="color: var(--accent, #4338ca)">{{ blockedName ? `Sauf ${blockedName}` : official ? 'Banque, Orange, MTN…' : 'Toutes les apps' }}</strong>
          </span>
        </div>
        <img v-else-if="qr" :src="qr" alt="QR code de paiement" class="poster-qr" width="200" height="200" />
        <div v-else class="qr-placeholder" />
        <strong v-if="blockedName && !waveQr" style="color: #b45309">Toutes les apps sauf {{ blockedName }}</strong>
        <template v-if="amount">
          <span class="poster-amount">{{ formatAmount(amount) }}</span>
          <span v-if="note.trim()" class="muted">{{ note.trim() }}</span>
        </template>
        <span v-else class="poster-hint">Paie avec l'app de ton choix</span>
        <span class="poster-apps">
          <span v-for="a in POSTER_APPS" :key="a.label" class="poster-app" :style="{ '--c1': a.c1, '--c2': a.c2, '--ink-card': a.ink }">{{ a.label }}</span>
        </span>
        <span class="poster-link">{{ official ? `QR PI-SPI officiel · ou ouvre ${prettyLink(link)}` : prettyLink(link) }}</span>
      </div>
      <p class="poster-foot">L'argent arrive directement sur mon compte · Pas besoin de compte Teliyaa pour payer</p>
    </div>

    <div class="grid2">
      <button type="button" class="btn" :disabled="busy" @click="saveImage"><Icon name="image" :size="18" /> {{ busy ? 'Image…' : 'Image' }}</button>
      <button type="button" class="btn secondary" @click="print"><Icon name="print" :size="18" /> Imprimer</button>
    </div>
    <div class="grid2">
      <button type="button" class="btn secondary" @click="share"><Icon name="share" :size="18" /> Partager le lien</button>
      <button type="button" class="btn secondary" @click="copyLink"><Icon name="copy" :size="18" /> Copier</button>
    </div>
    <small class="muted center">L'image se partage sur WhatsApp (statut, groupe client) ou s'imprime chez un imprimeur. Colle-la près de ta caisse.</small>
  </main>
</template>
