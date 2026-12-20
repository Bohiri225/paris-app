# paris-app

Application web personnelle (PWA). Les données publiées sont **chiffrées** et ne s'affichent qu'avec le mot de passe du propriétaire.

- `moteur/` : robot Python. Il collecte les matchs et les cotes (football-data.co.uk, ESPN), calcule la probabilité juste de 14 marchés par match, puis chiffre le résultat (AES-GCM, PBKDF2).
- `site/` : l'appli (HTML/JS sans dépendance), publiée par GitHub Pages.
- `archive/` : archives quotidiennes chiffrées (premières et dernières cotes vues pour chaque match).
- `.github/workflows/robot.yml` : passages à 09:25, toutes les heures de 10:07 à 21:07, puis à 23:12 (GMT).

Aucun pari n'est garanti.
