# Silicium — ferme de calcul (idle)

Jeu idle mobile (PWA, HTML/JS sans dépendance). La ferme tourne appli fermée : à la réouverture,
le temps écoulé est rejoué (plafond 4 h + recherche Autonomie). Le labo avance sur l'heure réelle.

- Tester sur PC : `python -m http.server 8765` puis http://localhost:8765
- Mise à jour publiée : changer `VERSION` dans `sw.js`.
- Sauvegarde : localStorage du navigateur (export/import dans le menu ≡).
