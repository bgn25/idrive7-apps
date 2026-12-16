# Trapă (BMW X5 G05, iDrive 7)

Mașina văzută de sus, cu trapa panoramică și perdeaua, plus două butoane: **Trapă** și **Perdea**. Fiecare buton
deschide, închide sau oprește, la fel ca butonul din plafon.

> **Versiunea 0.1, experimentală. Nu trimite nicio comandă care schimbă ceva la mașină.**

## Ce face

| Setare **Mod** | Ce vezi | Ce face cu mașina |
|---|---|---|
| **Simulare** (implicit) | Butoanele mișcă trapa și perdeaua în desen, după regulile mașinii: perdeaua se deschide întâi, apoi trapa; perdeaua nu se închide peste trapa deschisă | Nimic |
| **Stare reală** | Desenul arată starea trimisă de mașină (`DoorsWindowsRoofMirrors`, dacă trimite câmpuri de trapă) | Doar citire. Butoanele afișează că nu sunt încă active |

La pornire, aplicația întreabă modulul de plafon (FZD, adresa `0x56`) cine e (`22 F150`, `22 F18A`). Cererile trec
prin `kit/readonly-diag.js`, care oprește orice nu e citire înainte să ajungă la mașină. Răspunsurile și câmpurile
de stare primite de la mașină se scriu în jurnalul aplicației (`trapa.log`, liniile care încep cu `trapa:`).
Jurnalul ăsta e necesar pentru versiunea care va comanda trapa reală.

## Instalare

1. Fă un fork pe GitHub la `cauliflowermossgrape/idrive7-apps` și pune folderul `apps/trapa` în fork.
2. În **MGU Store** pe mașină: **Settings → Add source**, introdu `<utilizatorul-tău>/idrive7-apps`, ramura `main`.
3. Instalează **Trapă**. Store-ul instalează singur GPU renderer-ul și Controller gate, de care are nevoie.

## Fișiere

- `app.json`: id, semnale, ecran, setări
- `main.js`: butoanele, modurile, citirea stării și a FZD
- `roof.js`: modelul trapei și al perdelei, plus citirea câmpurilor de trapă din starea mașinii
- `view.js`: desenul

Nu e afiliată cu BMW. O folosești pe propria răspundere.
