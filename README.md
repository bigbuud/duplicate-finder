# Duplicate Finder

Webapp/container om bestanden te vinden met dezelfde bestandsnaam (extensie wordt genegeerd), ook in verschillende mappen.

## Functies
- Recursief scannen van gekoppelde mappen
- Bestandsnamen vergelijken zonder extensie, hoofdletterongevoelig
- Modus: alleen verschillende extensies, of alle dubbele stems
- Resultaten met locatie, extensie, bestandsgrootte en wijzigingsdatum
- Filteren en CSV-export
- Meerdere bestanden selecteren (vinkjes, hele groep, shift-klik voor een reeks, "Selecteer zichtbare") en in één keer naar de prullenbak verplaatsen
- Filteren op meerdere extensies tegelijk met klikbare chips, plus snelkeuzes "Video" (mkv, mp4, …) en "Ondertitels & metadata" (nfo, srt, …)
- Kies bv. `.mp4` en `.mkv` en toon alleen groepen waar beide samen voorkomen (schakelaar "met alle gekozen extensies"); snelknoppen: kleinste/grootste per groep of alle bestanden van één extensie selecteren
- Prullenbak als vaste tab met teller: bulk terugzetten, bulk definitief verwijderen, filteren op extensie en prullenbak legen
- Na verwijderen blijft de resultatenlijst staan (geen hele herscan nodig)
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

## Trash / Prullenbak
Deleting from the result list moves the file into a hidden `.duplicate-finder-trash` folder at the root of its mounted folder (same filesystem, so rename/move). Metadata is stored beside the trashed item. The app Trash view supports restoring files to their original path or permanently deleting them. Existing files at the original restore location prevent restore (no overwrite). Trash folders are excluded from scans.

**Back up your NAS as usual.** Permanent deletion from the Trash view is irreversible.

## Scanpad
Scanpad is relatief aan `/scan`. Leeg betekent alle toegankelijke folders binnen `/scan`. Traversal buiten de scanroot wordt geblokkeerd.

## Veilig verwijderen
- Per bestand staat een knop **Naar prullenbak** met bevestiging; of selecteer er meerdere en gebruik de balk onderaan.
- Restore is beschikbaar vanuit de Prullenbak-view en weigert een bestaand doelbestand te overschrijven.
- Definitief verwijderen is alleen vanuit de prullenbak beschikbaar, met extra bevestiging.
- De container krijgt read-write toegang tot gekoppelde mappen. De API beperkt paden tot `/scan` en verplaatst/verwijdert alleen gewone bestanden.
- Gebruik de webapp alleen op een vertrouwd netwerk; er is geen ingebouwde login.

## Bekende beperkingen
- Een scan draait in het geheugen en is on-demand; er is geen database of scan-cache.
- De app groepeert op filename stem (laatste extensie wordt verwijderd). Bijvoorbeeld `Movie.part1.mkv` wordt gegroepeerd onder `movie.part1`.
- Symlinks worden niet gevolgd.
- Er is geen rename-functie.
- Bulkacties zijn beperkt tot 5000 bestanden per keer.


## Problemen oplossen

**`EACCES: permission denied, rename ...` bij naar de prullenbak verplaatsen**
De container draait standaard als gebruiker `node` (uid 1000) en mag dan niet schrijven in je mediamappen.
Zet in `docker-compose.yml` bij de service `user: "UID:GID"` van de eigenaar van je bestanden
(controleer met `ls -ln /volume1/jouwmap` of in DSM; voorbeeld Synology: `user: "1026:100"`).
Deploy daarna opnieuw met een verse pull van de image.

- Bestaat `.duplicate-finder-trash` al met een andere eigenaar? Verwijder die map (als hij leeg is) of `chown` hem naar dezelfde UID:GID.
- Staat het volume op `:ro`? Haal dat weg, anders kan er niets verplaatst worden.
- Op Synology kunnen ook ACL's (DSM > Gedeelde map > Rechten) schrijven blokkeren: geef de gebruiker daar lees- en schrijfrechten.
- Zie je de oude interface nog? Hard refresh (Ctrl+F5) en controleer rechtsonder het versienummer (v1.2.0 of hoger).
