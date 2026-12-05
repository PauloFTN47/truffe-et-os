# Truffe & Os

Appli partagée de Paul et Lily : liste de courses, stock de la maison (3 états : En stock / Bientôt fini / Fini).

- Front : GitHub Pages (ce dépôt), installable sur téléphone.
- Backend : Google Apps Script « Truffe & Os — API » + Google Sheet « Truffe & Os — données ».
- Chacun ouvre l'appli avec son lien personnel (`?k=…`), sans mot de passe.

Après une modification du front : incrémenter `?v=` dans `index.html` et `VERSION` dans `sw.js`.
