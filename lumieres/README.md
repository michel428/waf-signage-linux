# WAF Lumières — appli du PC musique (Linux Mint / Ubuntu)

- **Écoute le son du PC** (Spotify, YouTube…) ou l'**entrée ligne** (table de mixage), sans micro.
- Repère basses, temps forts et tempo, et les envoie à la **box Android des lyres** sur le réseau local.
  La box garde l'adaptateur DMX et la main sur les lumières : elle ne suit la musique que pendant les cours
  « ♪ » (admin → Lumières → Selon les cours) ou quand la console le demande (« Suivre la musique »).
- Affiche la **console lumière** du signage (coller le lien de la télécommande coach).

Effet : l'intensité respire sur les basses (jamais sous 25 à 90 % selon le réglage), couleurs et mouvements
accélèrent sur les temps forts. Toujours en fondu : **aucun flash, aucun stroboscope**.

## Installer
Releases du dépôt `waf-signage-linux` → `waf-lumieres.deb`, puis :
```
sudo apt install ./waf-lumieres.deb
```
Lancer **WAF Lumières** depuis le menu (une fois) : elle se relance ensuite à chaque ouverture de session.
Fermer la fenêtre la réduit (l'écoute continue) ; « Quitter » en bas du panneau pour l'arrêter.

La box Android doit avoir l'appli 2.0.x récente (mode musique) et être sur le même réseau (port UDP 47712).
