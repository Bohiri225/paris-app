# paris-app : notes de développement

Dépôt **public** : n'y écrire aucune donnée personnelle, aucun mot de passe ni aucun pronostic en clair.
Le contexte du projet, les règles et la méthode sont dans le dépôt privé `paris` (CLAUDE.md et rapports).

- Moteur : `APP_PASSWORD=... python moteur/run.py --site site --archive archive` (dépendances : numpy, cryptography).
- Le chiffrement doit rester compatible avec `site/app.js` : gzip → AES-256-GCM, clé PBKDF2-SHA256 (250 000 itérations, sel de 16 octets, IV de 12 octets).
- Marge de sécurité de la cote minimum (`MARGE` dans run.py) : 2 % pour un marché direct avec la source moyenne football-data, 3 % pour un marché dérivé ; 1 point de plus avec DraftKings seul.
- ESPN refuse un User-Agent qui contient « robot » : garder `Mozilla/5.0`.
- Tester l'appli sur un téléphone simulé (Playwright, Pixel 7) avant chaque publication : déchiffrement, saisie de cote, ticket, bilan, aucune erreur de console.
