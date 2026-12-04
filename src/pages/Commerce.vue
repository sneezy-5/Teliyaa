<script setup lang="ts">
import QRCode from 'qrcode';
import { computed, onMounted, ref, watch, watchEffect } from 'vue';
import Icon from '../components/Icon.vue';
import TopBar from '../components/TopBar.vue';
import { api } from '../lib/api';
import { formatAmount, formatPhone, parseAmount } from '../lib/format';
import { copyText, payLink, prettyLink, shareText } from '../lib/links';
import { buildPispiQr, countryFromPhone, isPaymentAddress } from '../lib/pispiQr';
import { POSTER_APPS, posterPng, shareOrSavePng, type PosterNumber, type PosterQr } from '../lib/poster';
import { aliasDisplayName, getProvider, PAYER_APPS } from '../lib/providers';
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

/**
 * Ce que le commerçant a coché / décoché pour l'affiche (clé = id du compte).
 * Par défaut : tous les QR Wave, et les numéros déjà affichés sur sa page de paiement.
 */
const pick = ref<Record<string, boolean>>({});
const isPicked = (a: Alias, byDefault: boolean) => pick.value[a.id] ?? byDefault;
const togglePick = (a: Alias, byDefault: boolean) => (pick.value = { ...pick.value, [a.id]: !isPicked(a, byDefault) });

/** Comptes Wave visibles avec un lien (marchand ou QR perso) : un QR « Wave » chacun, 2 au plus sur l'affiche */
const MAX_WAVE_QR = 2;
const waveAccounts = computed(() => (aliases.value ?? []).filter((a) => a.visible && a.provider_id === 'wave' && waveLinkKind(a.pay_link)));
const pickedWaves = computed(() => waveAccounts.value.filter((a) => isPicked(a, true)));
const waves = computed(() => pickedWaves.value.slice(0, MAX_WAVE_QR));

/** Numéros de compte (Wave, Orange, MTN, Moov) pour un transfert normal : la solution des clients du même opérateur */
const numberAccounts = computed(() => {
  const seen = new Set<string>();
  return (aliases.value ?? []).filter((a) => {
    if (!a.visible || !a.account_phone || getProvider(a.provider_id).kind !== 'wallet') return false;
    if (waves.value.some((w) => w.id === a.id)) return false; // déjà son QR Wave
    const key = `${a.provider_id}:${a.account_phone}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
});
const numberDefault = (a: Alias) => a.account_phone_visible === true;
const MAX_NUMBERS = 4;
const numbers = computed(() => numberAccounts.value.filter((a) => isPicked(a, numberDefault(a))).slice(0, MAX_NUMBERS));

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
    (waves.value.length ? addresses.value.find((a) => a.provider_id === 'wave') : null) ??
    addresses.value[0] ??
    null
);
/** Opérateur dont les clients ne pourront pas payer avec le QR officiel (null = tout le monde peut) */
const blockedId = computed(() => {
  const a = chosenAddress.value;
  if (!official.value || !a || getProvider(a.provider_id).kind !== 'wallet') return null;
  if (a.provider_id === 'wave' && waves.value.length) return null;
  return a.provider_id;
});
const blockedName = computed(() => (blockedId.value ? getProvider(blockedId.value).name : null));
/** Ses clients ont quand même une solution : son numéro est sur l'affiche */
const blockedCovered = computed(() => Boolean(blockedId.value && numbers.value.some((a) => a.provider_id === blockedId.value)));
/** Un compte de cet opérateur a un numéro, mais il n'est pas coché */
const blockedCanCover = computed(() => Boolean(blockedId.value && numberAccounts.value.some((a) => a.provider_id === blockedId.value)));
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

/** Noms courts des apps, pour les légendes sous les QR */
const SHORT: Record<string, string> = { wave: 'Wave', 'orange-money': 'Orange', 'mtn-momo': 'MTN', 'moov-money': 'Moov' };
const WAVE_COLOR = '#0b6fc2';
const ACCENT = '#4338ca';

/** Les QR de l'affiche, de gauche à droite : chaque compte Wave, puis le QR PI-SPI (ou le lien Teliyaa) */
const posterQrs = computed<PosterQr[]>(() => {
  const list: PosterQr[] = waves.value.map((a) => ({
    text: a.pay_link!,
    title: 'Wave',
    caption: a.name?.trim() || (waves.value.length > 1 && a.account_phone ? formatPhone(a.account_phone) : 'scanne avec Wave'),
    color: WAVE_COLOR
  }));
  if (official.value) {
    // Les apps qui peuvent scanner ce QR : pas l'opérateur du compte qui reçoit, pas Wave s'il a déjà son QR
    const apps = PAYER_APPS.filter((p) => p.id !== blockedId.value && !(waves.value.length && p.id === 'wave')).map((p) => SHORT[p.id] ?? p.name);
    list.push({ text: officialText.value!, title: waves.value.length ? 'Autres apps' : 'Toutes les apps', caption: [...apps, 'banques'].join(', '), color: ACCENT });
  } else {
    list.push({ text: link.value, title: waves.value.length ? 'Autres apps' : 'Toutes les apps', caption: 'appareil photo', color: ACCENT });
  }
  return list;
});
const posterNumbers = computed<PosterNumber[]>(() =>
  numbers.value.map((a) => {
    const p = getProvider(a.provider_id);
    return { label: p.name, number: formatPhone(a.account_phone!), c1: p.card[0], c2: p.card[1], ink: p.cardInk ?? '#ffffff' };
  })
);

/** Images des QR pour l'aperçu (déclaré après tout ce qu'il lit : il tourne dès l'ouverture) */
const qrImages = ref<(string | null)[]>([]);
watchEffect(async (onCleanup) => {
  let alive = true;
  onCleanup(() => (alive = false));
  const texts = posterQrs.value.map((q) => q.text);
  const urls = await Promise.all(
    texts.map((t) => QRCode.toDataURL(t, { margin: 1, width: 480, color: { dark: '#111827', light: '#FFFFFF' } }).catch(() => null))
  );
  if (alive) qrImages.value = urls;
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
      qrs: posterQrs.value,
      numbers: posterNumbers.value,
      official: official.value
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
        <p v-if="blockedName && blockedCovered" class="note info">
          <Icon name="check" />
          <span>Tes clients {{ blockedName }} ne peuvent pas scanner le QR PI-SPI (même opérateur), mais ils ont ton numéro {{ blockedName }} sur l'affiche.</span>
        </p>
        <component
          :is="chosenAddress?.provider_id === 'wave' ? 'RouterLink' : 'div'"
          v-else-if="blockedName && chosenAddress"
          :to="`/aliases/${chosenAddress.id}`"
          class="note warn"
        >
          <Icon name="alert" />
          <span>
            <strong>Tes clients {{ blockedName }} ne pourront pas payer avec ce QR</strong> : il mène à ton compte {{ blockedName }}, et PI-SPI ne fait
            pas les transferts dans le même opérateur.
            <template v-if="blockedCanCover"> Coche ton numéro {{ blockedName }} dans « Sur l'affiche » : ils te paieront par transfert normal.</template>
            <template v-else-if="chosenAddress.provider_id === 'wave'"> Ajoute ton code marchand Wave à ce compte (un QR « Wave » apparaîtra).</template>
            <template v-if="addresses.length > 1"> Tu peux aussi choisir un autre compte qui reçoit, idéalement une banque.</template>
            <template v-else-if="!blockedCanCover"> Une adresse de paiement bancaire évite ce problème.</template>
          </span>
        </component>
        <small class="muted">
          Le client scanne avec l'app de sa banque ou son wallet : ton adresse{{ amount ? ' et le montant sont' : ' est' }} déjà rempli{{ amount ? 's' : 'e' }}.
          Teste-le une fois avec ton propre téléphone avant d'imprimer.
        </small>
      </template>
    </template>
    <small v-else class="muted">Le lien s'ouvre avec n'importe quel appareil photo et montre tous tes comptes.</small>

    <!-- Ce qui va sur l'affiche : QR Wave de chaque compte, numéros pour le transfert normal -->
    <div v-if="waveAccounts.length || numberAccounts.length" class="field">
      <span>Sur l'affiche</span>
      <div class="pick-list">
        <label v-for="a in waveAccounts" :key="a.id" class="pick">
          <input type="checkbox" :checked="isPicked(a, true)" @change="togglePick(a, true)" />
          <span><strong>QR Wave</strong> · {{ aliasDisplayName(a) }}</span>
        </label>
        <label v-for="a in numberAccounts" :key="a.id" class="pick">
          <input type="checkbox" :checked="isPicked(a, numberDefault(a))" @change="togglePick(a, numberDefault(a))" />
          <span><strong>Numéro {{ getProvider(a.provider_id).name }}</strong> · {{ formatPhone(a.account_phone!) }}</span>
        </label>
      </div>
      <small v-if="pickedWaves.length > MAX_WAVE_QR" class="error">{{ MAX_WAVE_QR }} QR Wave au plus : seuls les {{ MAX_WAVE_QR }} premiers iront sur l'affiche.</small>
      <small v-else class="muted">Les numéros servent aux clients du même opérateur (Orange → Orange…) : ils paient par transfert normal.</small>
    </div>

    <!-- Aperçu (c'est aussi ce qui s'imprime) -->
    <div class="poster" aria-label="Aperçu de l'affiche">
      <div class="poster-inner">
        <span class="poster-brand"><img :src="logoUrl" alt="" width="22" height="22" /> Teliyaa</span>
        <strong class="poster-name">{{ shopName.trim() || profile.full_name }}</strong>
        <span v-if="amount" class="poster-amount">{{ formatAmount(amount) }}<template v-if="note.trim()"> · {{ note.trim() }}</template></span>
        <span class="muted">{{ posterNumbers.length ? 'Scanne avec ton app, ou envoie sur mon numéro' : 'Scanne avec ton app' }}</span>
        <div :class="['poster-qrs', `n${posterQrs.length}`]">
          <span v-for="(q, i) in posterQrs" :key="q.text" class="poster-qrbox">
            <img v-if="qrImages[i]" :src="qrImages[i]!" :alt="`QR ${q.title}`" class="poster-qr" />
            <span v-else class="qr-placeholder" />
            <strong :style="{ color: q.color }">{{ q.title }}</strong>
            <small v-if="q.caption" class="muted">{{ q.caption }}</small>
          </span>
        </div>
        <template v-if="posterNumbers.length">
          <strong class="poster-numtitle">— Ou envoie sur mon numéro —</strong>
          <span v-for="n in posterNumbers" :key="n.label + n.number" class="poster-num">
            <span class="poster-app" :style="{ '--c1': n.c1, '--c2': n.c2, '--ink-card': n.ink }">{{ n.label }}</span>
            <strong class="mono">{{ n.number }}</strong>
          </span>
        </template>
        <span v-else class="poster-apps">
          <span v-for="a in POSTER_APPS" :key="a.label" class="poster-app" :style="{ '--c1': a.c1, '--c2': a.c2, '--ink-card': a.ink }">{{ a.label }}</span>
        </span>
        <span class="poster-link">Toutes mes options : {{ prettyLink(link) }}</span>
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

<style scoped>
.pick-list {
  display: grid;
  gap: 8px;
}
.pick {
  display: flex;
  align-items: center;
  gap: 10px;
  font-weight: 400;
}
.pick input {
  width: 20px;
  height: 20px;
  flex: none;
}
/* QR côte à côte : leur taille baisse avec leur nombre */
.poster-qrs {
  display: flex;
  justify-content: center;
  gap: 10px;
  width: 100%;
}
.poster-qrbox {
  display: grid;
  justify-items: center;
  gap: 2px;
  min-width: 0;
  text-align: center;
}
.poster-qrbox small {
  font-size: 11px;
  line-height: 1.25;
}
.poster-qrs .poster-qr,
.poster-qrs .qr-placeholder {
  display: block;
  width: 200px;
  height: 200px;
}
.poster-qrs.n2 .poster-qr,
.poster-qrs.n2 .qr-placeholder {
  width: 140px;
  height: 140px;
}
.poster-qrs.n3 .poster-qr,
.poster-qrs.n3 .qr-placeholder {
  width: 96px;
  height: 96px;
}
.poster-numtitle {
  margin-top: 6px;
  font-size: 14px;
}
.poster-num {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  max-width: 300px;
  padding: 4px 10px 4px 4px;
  border-radius: 12px;
  background: #f3f4f6;
}
@media print {
  .poster-qrs .poster-qr {
    width: 360px;
    height: 360px;
  }
  .poster-qrs.n2 .poster-qr {
    width: 280px;
    height: 280px;
  }
  .poster-qrs.n3 .poster-qr {
    width: 200px;
    height: 200px;
  }
  .poster-qrbox small {
    font-size: 16px;
  }
  .poster-numtitle {
    font-size: 22px;
  }
  .poster-num {
    max-width: 520px;
    font-size: 26px;
    padding: 6px 16px 6px 6px;
  }
}
</style>
