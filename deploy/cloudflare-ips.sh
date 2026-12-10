#!/usr/bin/env bash
# =====================================================================
# Teliyaa derrière Cloudflare : à lancer sur le serveur (root), puis une fois par mois (cron).
#
#   sudo bash deploy/cloudflare-ips.sh
#
# Écrit deux fichiers (les autres sites du Nginx ne sont pas concernés) :
# - /etc/nginx/cloudflare/realip.conf : vraie IP des visiteurs. Derrière Cloudflare, Nginx voit l'IP de
#   Cloudflare ; sans ce fichier, les limites anti-abus de l'app bloqueraient tout le monde d'un coup.
# - /etc/nginx/cloudflare-geo/geo.conf : $teliyaa_from_cf = 1 si la connexion vient de Cloudflare.
#   Sert à refuser, pour teliyaa.com seulement, un robot qui viendrait directement sur l'IP du serveur
#   (voir le bloc « if ($teliyaa_from_cf = 0) » dans nginx-teliyaa.conf).
# =====================================================================
set -euo pipefail

DIR=/etc/nginx/cloudflare
GEO_DIR=/etc/nginx/cloudflare-geo
OUT="$DIR/realip.conf"

v4=$(curl -fsS https://www.cloudflare.com/ips-v4)
v6=$(curl -fsS https://www.cloudflare.com/ips-v6)
if [ -z "$v4" ] || [ -z "$v6" ]; then
  echo "Liste Cloudflare vide : rien n'est changé." >&2
  exit 1
fi

mkdir -p "$DIR"
{
  echo "# Généré par deploy/cloudflare-ips.sh le $(date -u +%F). Ne pas modifier à la main."
  for ip in $v4 $v6; do echo "set_real_ip_from $ip;"; done
  # Cloudflare met l'IP du visiteur dans cet en-tête (on ne le croit que s'il vient de Cloudflare)
  echo "real_ip_header CF-Connecting-IP;"
} > "$OUT.tmp"
mv "$OUT.tmp" "$OUT"

# Connexion venue de Cloudflare ? On regarde l'adresse de la connexion ($realip_remote_addr),
# pas celle du visiteur (qui, elle, est remplacée par la vraie IP ci-dessus).
mkdir -p "$GEO_DIR"
{
  echo "# Généré par deploy/cloudflare-ips.sh le $(date -u +%F). Ne pas modifier à la main."
  echo "geo \$realip_remote_addr \$teliyaa_from_cf {"
  echo "    default 0;"
  for ip in $v4 $v6; do echo "    $ip 1;"; done
  echo "}"
} > "$GEO_DIR/geo.conf.tmp"
mv "$GEO_DIR/geo.conf.tmp" "$GEO_DIR/geo.conf"

# Liste de blocage (deny …;) : créée vide la première fois
[ -f "$DIR/blocked.conf" ] || echo "# Une ligne par adresse ou réseau à bloquer, ex. : deny 185.228.3.0/24;" > "$DIR/blocked.conf"

nginx -t
systemctl reload nginx
echo "Nginx : adresses Cloudflare à jour ($OUT, $GEO_DIR/geo.conf)."
