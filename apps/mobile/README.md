# PoseChrono — version Android (téléphone et tablette)

Application Android construite avec [Capacitor](https://capacitorjs.com/) (version 9) à
partir du même code web que le plugin Eagle et l'app desktop.

**Étape 1 (ce dossier)** : une app de références pour dessiner sur papier.
- Images du téléphone : dossiers ou photos choisis via le sélecteur Android (Storage
  Access Framework). L'accès reste mémorisé après un redémarrage.
- Images de l'ordinateur : le téléphone **rejoint** une session de synchro (réseau local
  ou en ligne) comme participant.
- Écran gardé allumé pendant une session.
- Pas de module de dessin (ni sur téléphone, ni sur tablette à cette étape).
- Format détecté par la taille d'écran : téléphone si le petit côté fait moins de
  600 dp, sinon tablette.

---

## 1. Tester dans le navigateur (sans Android Studio)

Depuis la racine du dépôt :

```powershell
npm run mobile:preview
```

Puis ouvrir <http://127.0.0.1:5180/> dans Chrome ou Edge, activer la vue appareil
(`F12` puis `Ctrl+Maj+M`) et choisir un téléphone (ex. 360 × 740) ou une tablette
(ex. 800 × 1280). Pour forcer un format : `?formFactor=phone` ou `?formFactor=tablet`.
Recharger la page après un changement de taille d'écran.

En aperçu, « Ajouter un dossier » ouvre le sélecteur de dossiers du navigateur ; les images
restent en mémoire le temps de la page (rien n'est mémorisé, contrairement à l'app).

## 2. Prérequis pour compiler l'app

- **Node.js 24 ou plus** (déjà installé sur le PC : v25).
- **Android Studio 2026.1.4 ou plus récent** (exigé par Capacitor 9). Il installe
  lui-même le JDK et le SDK Android. Au premier lancement, accepter l'installation du
  SDK Android (API 37) proposée par l'assistant.
- Un téléphone ou une tablette Android 8.0 ou plus récent (API 26, minimum de
  Capacitor 9), avec le **débogage USB** activé (Paramètres → À propos → appuyer
  7 fois sur « Numéro de build », puis Options pour les développeurs → Débogage USB).

## 3. Première compilation

Dans un terminal PowerShell :

```powershell
cd apps/mobile
npm install
npm run android:add
npm run android:open
```

- `npm install` télécharge Capacitor (`@capacitor/core`, `android`, `app`, `cli`).
- `npm run android:add` :
  1. copie les fichiers web dans `apps/mobile/www` (`scripts/sync-mobile-web.js`) ;
  2. crée le projet Android dans `apps/mobile/android` (`npx cap add android`) ;
  3. installe le plugin natif PoseChrono (`scripts/setup-android.js`, voir §6).
- `npm run android:open` ouvre le projet dans Android Studio.

Dans Android Studio : attendre la fin de « Gradle sync » (la première fois, Gradle
télécharge ses dépendances), brancher l'appareil, le choisir dans la liste en haut, puis
cliquer sur ▶ **Run**.

> Le dossier `android/` est du code source (il contient le plugin natif) : il pourra
> être commité une fois la première compilation validée. `www/` et `node_modules/` sont
> générés et ignorés par git.

> ▶ Run installe une **version de test séparée**, « PoseChrono TEST », à côté de la version
> publiée : elle a ses propres réglages et ne la remplace pas.

## 4. Après une modification du code web

```powershell
cd apps/mobile
npm run android:sync
```

Puis ▶ Run dans Android Studio. `android:sync` recopie `www/`, met à jour le projet
Android (`cap sync`) et vérifie que le plugin natif est toujours enregistré.

Après une modification de `js/plugin.js` ou de `packages/shared/*`, lancer d'abord à la
racine `npm run build:minify` et `npm run desktop:sync-web`, comme pour les autres
versions.

## 5. Créer un APK à installer

Android Studio → **Build → Generate App Bundles or APKs → Generate APKs**. L'APK de
débogage se trouve dans `android/app/build/outputs/apk/debug/`. Pour une version
« release » signée : **Build → Generate Signed App Bundle or APK** (garder précieusement
le fichier de clé créé à cette occasion : il faut le même pour toutes les mises à jour).

Une fois l'APK signé créé (variante **release**), le copier dans `dist/android` sous son
nom de publication (`PoseChrono_v1.3.0_androidMobile.apk`), depuis la racine du dépôt :

```powershell
npm run android:package
```

Publier l'APK dans la **même** release GitHub que les versions Eagle et Windows : une
release séparée deviendrait la « dernière version » et fausserait leurs mises à jour.

**Avis de mise à jour.** L'app consulte la dernière version publiée sur GitHub (au
lancement, puis toutes les 6 h au plus) et propose de la télécharger, une fois par jour au
maximum. Pour qu'il apparaisse, la release GitHub doit :
- avoir un numéro (tag) supérieur au `versionName` installé, par exemple `1.3.0` ;
- contenir un fichier `.apk` (par exemple `PoseChrono_v1.3.0_androidMobile.apk`), signé avec
  **la même clé** que la version installée, sinon Android refuse la mise à jour.

À chaque version distribuée, augmenter `versionCode` et mettre à jour `versionName` dans
`android/app/build.gradle`.

## 6. Organisation

| Fichier | Rôle |
|---|---|
| `js/platform/mobile-adapter.js` (racine) | Adaptateur de plateforme mobile : médias, préférences, capacités, format d'appareil, bouton retour, écran allumé. |
| `js/platform/mobile-ui.js` (racine) | Interface mobile : glisser pour changer d'image, zoom à deux doigts ou double appui, présentation des gestes, bouton Filtres, icônes dans la carte d'accueil, plein écran en session. |
| `css/mobile.css` (racine) | Mise en page tactile (téléphone / tablette, portrait / paysage). |
| `scripts/sync-mobile-web.js` (racine) | Copie le web dans `www/` et adapte `index.html` (adaptateur mobile, `mobile.css`, `viewport-fit=cover`). N'embarque pas le module de dessin. |
| `scripts/serve-mobile-preview.js` (racine) | Serveur local de l'aperçu navigateur (127.0.0.1 uniquement). |
| `native/android/PoseChronoMediaPlugin.java` | Plugin natif : sélecteurs SAF avec accès persistant, liste récursive d'un dossier, vignettes et conversion HEIC (`/_posechrono_image_`), écran allumé, liens externes. Lecture seule. |
| `native/android/PoseChronoNasPlugin.java` | Lecture d'un NAS par WebDAV : liste et lecture seulement, mot de passe chiffré (Keystore), exclu des sauvegardes Android. |
| `js/platform/mobile-nas.js` (racine) | Écran « Mon NAS » : connexion et choix d'une bibliothèque Eagle. |
| `scripts/setup-android.js` | Copie les plugins à côté de `MainActivity.java` et l'enregistre (`registerPlugin` avant `super.onCreate`). Idempotent. |
| `capacitor.config.json` | Identifiant `com.posechrono.mobile`, dossier web `www`. |

Ces quatre fichiers (`mobile-adapter.js`, `mobile-ui.js`, `mobile-nas.js`, `mobile.css`) ne sont chargés que par la version
mobile : l'`index.html` racine (Eagle) ne les référence pas, et ils sont exclus du paquet
Eagle (`release-eagle.js`) et de la copie desktop (`sync-desktop-web.js`).

Bouton retour Android : fermeture du menu, du zoom ou de la fenêtre ouverte ; en
session, deux appuis rapprochés terminent la session ; sur le bilan, retour à l'accueil ;
sur l'accueil, l'app passe en arrière-plan (plugin officiel `@capacitor/app`).

### Choix de configuration

- `server.androidScheme: "http"` : la page est servie en `http://localhost`. Une page
  `https` ne peut pas ouvrir la connexion `ws://192.168.x.x:8787` du relais local
  (« contenu mixte »). `localhost` reste un contexte sécurisé pour Chromium (Wake Lock,
  Web Crypto).
- `server.cleartext: true` : autorise le trafic non chiffré vers le relais local du
  réseau (le CLI l'écrit dans `network-security-config.xml`). Le relais en ligne reste en
  `wss://`.

## 7. Rejoindre une session depuis le téléphone

- **Réseau local** : sur l'ordinateur, lancer la session et démarrer le serveur local,
  puis « Copier l'adresse serveur » (ex. `ws://192.168.1.20:8787`). Sur le téléphone
  (même Wi-Fi) : icône de synchro → Réseau local → saisir cette adresse → ✓ → code de
  session → Rejoindre. L'adresse est proposée à nouveau la fois suivante.
- **En ligne** : Publique → code de session → Rejoindre.
- L'hôte envoie ses images (« Téléverser les poses ») ; sur le téléphone, « Récupérer
  les poses ». Le pare-feu Windows doit autoriser le port 8787 sur le réseau privé.

## 8. À vérifier sur un vrai appareil (non testable sans Android)

- Sélecteurs SAF et accès conservé après redémarrage du téléphone.
- Affichage des images via `http://localhost/_capacitor_content_/…` (y compris très
  grandes photos) et lecture des **vidéos** (requêtes partielles).
- Écran allumé pendant une session (`FLAG_KEEP_SCREEN_ON`).
- Connexion au relais local en `ws://` depuis l'app (pare-feu, réseau privé).
- Encoches et barres système (bord à bord, `env(safe-area-inset-*)`).
- Bouton retour et geste retour (prédictif sur Android 15+).
