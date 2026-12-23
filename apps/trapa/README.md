# Trapa (BMW X5 G05, iDrive 7)

Mașina văzută de sus, cu trapa panoramică și perdeaua, plus două butoane: **Trapă** și **Perdea**. Fiecare buton
deschide, închide sau oprește, la fel ca butonul din plafon.

> **Versiunea 1.0.** Butoanele apasă butonul din plafon prin modulul de plafon. Testată pe un X5 G05 cu FZD2 (index 0F2090).

## Ce face

| Setare **Mod** | Ce vezi | Ce face cu mașina |
|---|---|---|
| **Simulare** | Butoanele mișcă trapa și perdeaua în desen, după regulile mașinii: perdeaua se deschide întâi, apoi trapa; perdeaua nu se închide peste trapa deschisă | Nimic |
| **Mașina** (implicit) | Desenul arată starea citită direct din modulul de plafon (FZD, `22 D196` trapa, `22 D1BA` perdeaua, `22 D192` butonul din plafon), de două ori pe secundă cât e ecranul deschis | Doar citire, cu **Comenzi trapa: Oprite**. Cu **Pornite** (implicit), butoanele cer modulului de plafon să simuleze o apăsare a butonului din plafon (`31 01 A188`, comutator SHD+ESH, treapta a doua = automat): perdeaua merge înaintea geamului și anti-prinderea rămâne cea normală. Aplicația refuză dacă starea nu e la zi, dacă trapa nu e normată sau dacă perdeaua s-ar închide peste trapa deschisă |

Formatul răspunsurilor vine din descrierea publică EDIABAS a modulului de plafon din familia G11 (FZD_G11, Delphi). Dacă modulul tău răspunde altfel, aplicația scrie pe ecran „format necunoscut” și octeții primiți, în loc să ghicească. Toate cererile trec prin `kit/readonly-diag.js`, care oprește înainte să ajungă la mașină orice nu e citire.

Setarea **Detalii tehnice: Afișate** arată în stânga ce citește aplicația din modul (poziții în mm, starea butonului din plafon, F150).

## Instalare

1. Fă un fork pe GitHub la `cauliflowermossgrape/idrive7-apps` și pune folderul `apps/trapa` în fork.
2. În **MGU Store** pe mașină: **Settings → Add source**, introdu `<utilizatorul-tău>/idrive7-apps`, ramura `main`.
3. Instalează **Trapă**. Store-ul instalează singur GPU renderer-ul și Controller gate, de care are nevoie.

## Fișiere

- `app.json`: id, semnale, ecran, setări
- `main.js`: butoanele, modurile, citirea stării și a FZD
- `roof.js`: modelul simulat al trapei și al perdelei
- `fzd.js`: decodarea stării citite din modulul de plafon
- `ctl.js`: butoanele: ce apăsare se trimite și când (deschide, închide, stop, 100% din poziția de confort)
- `view.js`: desenul

Nu e afiliată cu BMW. O folosești pe propria răspundere.
