#!/bin/bash
# ─────────────────────────────────────────────────────────────────────────────
#  WAF Signage — PC d'affichage léger sous Debian (sans bureau)
#
#  À lancer sur une Debian 12/13 fraîchement installée SANS environnement de bureau
#  (« Sélection des logiciels » : seulement « utilitaires usuels du système ») :
#
#     wget -qO- https://raw.githubusercontent.com/michel428/waf-signage-linux/main/installer-debian.sh | sudo bash
#
#  Résultat : au démarrage, connexion automatique → Openbox → WAF Signage plein écran
#  sur chaque écran branché. Rien d'autre ne tourne.
#  Relançable sans risque (met à jour la config et l'appli).
# ─────────────────────────────────────────────────────────────────────────────
set -u
REPO="michel428/waf-signage-linux"
DEB_URL="https://github.com/$REPO/releases/latest/download/waf-signage.deb"

say()  { printf '\n\033[1;35m▶ %s\033[0m\n' "$*"; }
ok()   { printf '  \033[1;32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[1;33m!\033[0m %s\n' "$*"; }
die()  { printf '\n\033[1;31m✗ %s\033[0m\n' "$*"; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Lance ce script avec sudo (ou en root : su -  puis  bash installer-debian.sh)."
[ -f /etc/debian_version ] || die "Ce script est prévu pour Debian."

# Utilisateur qui fera tourner l'affichage : celui qui a lancé sudo, sinon le 1er compte créé
U="${SUDO_USER:-}"
[ -n "$U" ] && [ "$U" != root ] || U="$(getent passwd 1000 | cut -d: -f1)"
[ -n "$U" ] || die "Aucun compte utilisateur trouvé (crée-en un : adduser waf)."
H="$(getent passwd "$U" | cut -d: -f6)"
echo "Compte utilisé pour l'affichage : $U ($H)"

export DEBIAN_FRONTEND=noninteractive

# ── 1. Dépôts : composants « contrib non-free-firmware » (pilotes réseau/vidéo) ──
say "Dépôts Debian"
if [ -f /etc/apt/sources.list.d/debian.sources ]; then
  grep -q 'non-free-firmware' /etc/apt/sources.list.d/debian.sources || \
    sed -i 's/^Components: main.*/Components: main contrib non-free non-free-firmware/' /etc/apt/sources.list.d/debian.sources
fi
if [ -f /etc/apt/sources.list ]; then
  sed -i -E '/^deb(-src)? .*debian/ { /non-free-firmware/! s/ main( |$)/ main contrib non-free non-free-firmware\1/ }' /etc/apt/sources.list
  sed -i -E '/^deb cdrom:/ s/^/# /' /etc/apt/sources.list
fi
apt-get update -q || die "Pas d'accès Internet ? (vérifie le câble réseau)"
ok "dépôts prêts"

# ── 2. Le strict minimum pour afficher ──
say "Installation de l'affichage minimal (Xorg + Openbox)"
PKGS=(
  xserver-xorg-core xserver-xorg-input-libinput xinit x11-xserver-utils x11-utils
  openbox dbus-x11 unclutter-xfixes
  libgl1-mesa-dri mesa-va-drivers i965-va-driver vainfo
  pipewire-audio wireplumber
  fonts-dejavu-core fonts-noto-color-emoji fonts-liberation2
  curl ca-certificates python3 xdg-utils pciutils xterm
  unattended-upgrades zram-tools
  firmware-realtek firmware-misc-nonfree
)
# un paquet indisponible ne bloque pas les autres
AVAIL=(); for p in "${PKGS[@]}"; do apt-cache show "$p" >/dev/null 2>&1 && AVAIL+=("$p") || warn "paquet $p indisponible, ignoré"; done
apt-get install -y -q --no-install-recommends "${AVAIL[@]}" || die "Échec de l'installation des paquets."
ok "affichage installé"

# ── 3. WAF Signage (dernière version publiée sur GitHub) ──
say "Installation de WAF Signage"
TMP="$(mktemp -d)"
curl -fL --retry 3 -o "$TMP/waf-signage.deb" "$DEB_URL" || die "Téléchargement de l'appli impossible ($DEB_URL)."
apt-get install -y -q "$TMP/waf-signage.deb" || die "Installation de l'appli échouée."
rm -rf "$TMP"
BIN="$(command -v waf-signage || echo '/opt/WAF Signage/waf-signage')"
ok "appli installée : $BIN"

# ── 4. Décodage vidéo matériel (Intel) ──
say "Décodage vidéo par la carte graphique"
if lspci 2>/dev/null | grep -qi 'VGA.*Intel'; then
  DRV=""
  for d in iHD i965; do LIBVA_DRIVER_NAME=$d vainfo --display drm >/dev/null 2>&1 && { DRV=$d; break; }; done
  if [ -n "$DRV" ]; then
    sed -i '/^LIBVA_DRIVER_NAME=/d' /etc/environment; echo "LIBVA_DRIVER_NAME=$DRV" >> /etc/environment
    ok "pilote vidéo : $DRV"
  else warn "décodage matériel non détecté (l'appli lira les vidéos avec le processeur)"; fi
fi

# ── 5. Mémoire : zram (swap compressé en RAM au lieu du disque dur, bien plus rapide) ──
say "Mémoire"
if [ -f /etc/default/zramswap ]; then
  sed -i -E 's/^#?ALGO=.*/ALGO=zstd/; s/^#?PERCENT=.*/PERCENT=50/' /etc/default/zramswap
  systemctl enable --now zramswap >/dev/null 2>&1 || true
  ok "swap compressé en mémoire activé"
fi
sysctl -w vm.swappiness=20 >/dev/null; echo 'vm.swappiness=20' > /etc/sysctl.d/90-waf.conf

# ── 6. Connexion automatique sur l'écran 1 (tty1) → démarrage de l'affichage ──
say "Démarrage automatique"
mkdir -p /etc/systemd/system/getty@tty1.service.d
cat > /etc/systemd/system/getty@tty1.service.d/autologin.conf <<EOF
[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin $U --noclear %I \$TERM
EOF
# Démarrage plus rapide : pas d'attente du menu GRUB
if [ -f /etc/default/grub ]; then
  sed -i -E 's/^GRUB_TIMEOUT=.*/GRUB_TIMEOUT=1/' /etc/default/grub
  grep -q 'consoleblank=0' /etc/default/grub || sed -i -E 's/^(GRUB_CMDLINE_LINUX_DEFAULT="[^"]*)"/\1 consoleblank=0"/' /etc/default/grub
  update-grub >/dev/null 2>&1 || true
fi

# Lancement de X à la connexion sur tty1 uniquement (les autres consoles restent du texte : Ctrl+Alt+F2)
PROFILE="$H/.bash_profile"
touch "$PROFILE"
sed -i '/# WAF-KIOSK/,/# \/WAF-KIOSK/d' "$PROFILE"
cat >> "$PROFILE" <<'EOF'
# WAF-KIOSK
[ -f ~/.bashrc ] && . ~/.bashrc
if [ -z "${DISPLAY:-}" ] && [ "$(tty)" = /dev/tty1 ]; then
  exec startx -- -nolisten tcp vt1 >~/.waf-xsession.log 2>&1
fi
# /WAF-KIOSK
EOF

cat > "$H/.xinitrc" <<'EOF'
#!/bin/sh
exec openbox-session
EOF

# Ordre des écrans (de gauche à droite). Vide = ordre détecté automatiquement.
# Exemple :  ORDER="HDMI-1 VGA-1"
mkdir -p /etc/waf-signage
[ -f /etc/waf-signage/ecrans.conf ] || cat > /etc/waf-signage/ecrans.conf <<'EOF'
# Ordre des écrans de gauche à droite (Écran 1 = le premier).
# Noms visibles avec :  DISPLAY=:0 xrandr | grep connected
# Laisse vide pour l'ordre automatique. Exemple :
# ORDER="VGA-1 HDMI-1"
ORDER=""
EOF

mkdir -p "$H/.config/openbox"
cat > "$H/.config/openbox/autostart" <<EOF
# WAF Signage — lancé par Openbox au démarrage
. /etc/waf-signage/ecrans.conf 2>/dev/null
[ -f /etc/environment ] && export \$(grep -E '^LIBVA_DRIVER_NAME=' /etc/environment | xargs) 2>/dev/null

# Écrans côte à côte, chacun dans sa résolution native
OUTS="\${ORDER:-\$(xrandr | awk '/ connected/{print \$1}')}"
PREV=""
for o in \$OUTS; do
  if [ -z "\$PREV" ]; then xrandr --output "\$o" --auto --pos 0x0 --primary
  else xrandr --output "\$o" --auto --right-of "\$PREV"; fi
  PREV="\$o"
done

# Jamais d'économiseur ni de mise en veille (la veille du club est gérée par l'appli)
xset s off; xset s noblank; xset -dpms

# Souris cachée quand elle ne bouge pas
unclutter --timeout 3 --jitter 5 --ignore-scrolling &

# WAF Signage, relancé s'il se ferme ou plante
( while true; do "$BIN" --autostart; sleep 3; done ) &
EOF

# Openbox : aucun menu, aucune décoration, rien à cliquer par erreur
cat > "$H/.config/openbox/rc.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<openbox_config xmlns="http://openbox.org/3.4/rc">
  <focus><focusNew>yes</focusNew><followMouse>no</followMouse></focus>
  <placement><policy>Smart</policy></placement>
  <desktops><number>1</number></desktops>
  <applications>
    <application class="*"><decor>no</decor></application>
  </applications>
  <keyboard>
    <keybind key="C-A-t"><action name="Execute"><command>x-terminal-emulator</command></action></keybind>
  </keyboard>
  <mouse><context name="Root"></context></mouse>
</openbox_config>
EOF
chown -R "$U:$U" "$H/.config" "$H/.xinitrc" "$PROFILE"
usermod -aG video,audio,render,input "$U" 2>/dev/null || true
ok "connexion automatique → WAF Signage"

# ── 7. Mises à jour de sécurité Debian automatiques (l'appli se met à jour seule) ──
say "Mises à jour automatiques"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
ok "sécurité Debian : automatique · WAF Signage : chaque nuit"

# ── 8. Allègement : journaux limités, services inutiles coupés ──
mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=100M\n' > /etc/systemd/journald.conf.d/waf.conf
for s in ModemManager cups bluetooth avahi-daemon; do systemctl disable --now "$s" >/dev/null 2>&1 || true; done

say "C'est prêt !"
cat <<EOF

  Redémarre :   sudo reboot
  Les écrans s'allumeront directement sur WAF Signage.

  • Menu de l'écran : F1 (ou 5 clics dans le coin haut-gauche)
  • Écrans dans le mauvais ordre : sudo nano /etc/waf-signage/ecrans.conf
  • Console texte de secours : Ctrl+Alt+F2  (retour : Ctrl+Alt+F1)
  • Pense au BIOS (touche Suppr) : « Restore on AC Power Loss » → Power On

EOF
