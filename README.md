# Duplicate Finder

Webapp/container om bestanden te vinden met dezelfde bestandsnaam (extensie wordt genegeerd), ook in verschillende mappen.

## Functies
- Recursief scannen van gekoppelde mappen
- Bestandsnamen vergelijken zonder extensie, hoofdletterongevoelig
- Modus: alleen verschillende extensies, of alle dubbele stems
- Resultaten met locatie, extensie, bestandsgrootte en wijzigingsdatum
- Filteren en CSV-export
- Verwijderen vanuit de interface met bevestigingsdialoog (geen undo)
- Symlinks worden overgeslagen
- Docker image voor `linux/amd64` en `linux/arm64`

## GitHub / GHCR
Repository: `bigbuud/duplicate-finder`

Bij push naar `main` wordt automatisch de image gepubliceerd:
`ghcr.io/bigbuud/duplicate-finder:latest`

Tags zoals `v1.0.0` publiceren ook een versie-tag. De workflow gebruikt GitHub Actions en de ingebouwde `GITHUB_TOKEN`; geen PAT nodig als repository packages-publicatie goed ingesteld is.

## Dockhand / Synology
1. Zet de repository op GitHub.
2. Push de bestanden naar de `main`-branch.
3. Wacht tot GitHub Actions de image bouwt.
4. Maak in Dockhand een stack aan met `docker-compose.yml`.
5. Pas de volume-paden aan naar de mappen op je Synology.
6. Deploy en open `http://NAS-IP:3523`.

### Compose
De meegeleverde compose mount standaard `/volume1/video` en `/volume1/photo` read-write zodat verwijderen via de app werkt. Pas die paden aan indien ze anders heten. Let op: door read-write mounts kan de app bestanden verwijderen. De mount-paths in de container zijn `/scan/video` en `/scan/photo`. Laat het scanpad in de webapp leeg om alle mounts te scannen, of vul bijvoorbeeld `video/Films` in.

## Scanpad
Scanpad is relatief aan `/scan`. Leeg betekent alle toegankelijke folders binnen `/scan`. Traversal buiten de scanroot wordt geblokkeerd.

## Veilig verwijderen
- Per bestand staat een knop Verwijderen.
- Browserbevestiging vereist voor elke delete.
- Verwijderen is definitief; geen prullenbak of herstelmogelijkheid.
- De container krijgt read-write toegang tot de gekoppelde mappen, maar de API weigert paden buiten `/scan` en verwijdert alleen gewone bestanden.

## Bekende beperkingen
- Een scan draait in het geheugen en is on-demand; er is geen database of scan-cache.
- De app groepeert op filename stem (laatste extensie wordt verwijderd). Bijvoorbeeld `Movie.part1.mkv` wordt gegroepeerd onder `movie.part1`.
- Symlinks worden niet gevolgd.
- Er is geen delete/rename functie.
