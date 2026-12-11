# Navigateur vidéo — Planétarium

Application web (PWA) pour lancer les vidéos d'un planétarium mobile depuis une grille de vignettes.
Elle lit les vidéos **directement sur l'ordinateur** (rien n'est envoyé sur Internet) et s'installe comme un logiciel.

## Utilisation

- Navigateur **Chrome ou Edge** (l'accès aux dossiers locaux n'existe pas dans Firefox ni Safari).
- Premier lancement : **Réglages → Choisir le dossier principal** (celui qui contient les sous-dossiers `images` et `vidéos`),
  ou choisir séparément le dossier des vidéos et celui des vignettes. Le choix est mémorisé ; après un redémarrage du navigateur,
  un bouton **Autoriser** peut réapparaître (exigence de sécurité du navigateur).
- Une vidéo est associée à la vignette de même nom (`amas.mp4` ↔ `amas.jpg`). Un suffixe de résolution (`_2160x2160`) est ignoré.
- **Projection** : à chaque clic sur une vignette, une fenêtre s'ouvre en plein écran sur l'écran principal (réglable), lit la vidéo puis se referme à la fin ou à l'arrêt. Si le navigateur exige un clic pour le plein écran, la fenêtre l'indique.
- Chaque vignette indique la **durée** (en haut à droite) et une icône 🔊 si la vidéo a une **bande son** (en haut à gauche).
- Barre du bas : pause/reprise (`Espace`), arrêt (`Échap`), position dans la vidéo.
- **Chrono** (barre du haut) : un clic le remet à zéro et le relance.
- L'application s'installe depuis la barre d'adresse (icône d'installation) et fonctionne ensuite sans réseau.

## Lecteur VLC (option)

Dans **Réglages → Lecteur vidéo**, on peut choisir **VLC** (plein écran, mêmes options que l'ancien logiciel Python) à la place de la fenêtre du navigateur.
Un navigateur ne pouvant pas lancer VLC, l'option passe par un petit assistant Windows :

1. Réglages → **Télécharger l'assistant VLC**, puis double-clic sur `installer-vlc.bat` (installation dans le profil utilisateur, sans droits administrateur ; retrait : `installer-vlc.bat desinstaller`).
2. Renseigner le **chemin complet** du dossier des vidéos (ex. `D:\NAVIGATOR\vidéos`) — le navigateur ne le connaît pas — et, si besoin, celui de `vlc.exe`.
3. **Tester l'assistant**. Au premier lancement, cocher « Toujours autoriser » dans la fenêtre du navigateur.

L'assistant (lien `m80vlc://`) ne lance que VLC, uniquement sur un fichier vidéo existant, qu'il ne modifie jamais. Pause et déplacement se font dans VLC ; le bouton Arrêt ferme VLC.

## Déploiement (GitHub Pages)

Chaque envoi sur la branche `main` publie le dossier `app/` via `.github/workflows/deploy.yml`.
Dans les réglages du dépôt : **Settings → Pages → Source : GitHub Actions** (une seule fois).
L'application est alors disponible à `https://<utilisateur>.github.io/<nom-du-dépôt>/`.
Les dossiers `images/` et `vidéos/` ne sont **pas** versionnés (voir `.gitignore`).

## Développement

```sh
node dev-server.js    # http://localhost:8080/
```

| Fichier | Rôle |
|---|---|
| `app/index.html`, `style.css`, `app.js` | Fenêtre de pilotage : grille, réglages, chrono, barre de lecture |
| `app/player.html` | Fenêtre de projection (lecture plein cadre, pilotée par `BroadcastChannel`) |
| `app/assistant-vlc/installer-vlc.bat` | Installateur de l'assistant VLC (script + protocole `m80vlc://`) |
| `app/sw.js`, `app/manifest.webmanifest` | Mode hors ligne et installation (PWA) |

Durée et présence d'une piste audio sont lues dans l'en-tête des fichiers MP4 (quelques ko par fichier) puis mémorisées.
