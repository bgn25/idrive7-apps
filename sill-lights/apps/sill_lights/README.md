# Sill Lights: lumina de la praguri și mânere aprinsă

O aplicație iDrive 7 (MGU) pentru G05 X5 (testată în cod pentru BDC_G05, **netestată încă pe mașină**). Două
comutatoare: **Door sills** și **Door handles**. Când sunt ON, ieșirile de lumină respective ale BDC-ului
(body controller, adresa `0x40`) sunt ținute aprinse, reînnoite în fiecare secundă, până le stingi.

## De ce trebuie „găsite” mai întâi

Pe G87 M2, Seat Lights știe că logo-urile sunt pe ieșirea 45. Pentru G05 nu există o hartă publică a ieșirilor
pentru praguri și mânere, iar ea depinde și de echipare. De aceea aplicația le găsește pe mașină (ecranul **Find lights**):

1. Motorul pornit, toate ușile închise, luminile stinse.
2. **Watch 60 s**, apoi deschide și închide o ușă, încuie și descuie din cheie. Aplicația citește starea
   ieșirilor BDC (`22 E3B9`) și afișează fiecare ieșire care s-a aprins.
3. Alege o ieșire (**Previous / Next**) și apasă **Test 4 s**. Ieșirea se aprinde 4 secunde, iar tu te uiți la mașină.
4. **Use for...** o atribuie: praguri → mânere → niciuna.
5. **Done**, apoi aprinzi **Sills** sau **Handles** pe ecranul principal.

Dacă Watch nu găsește nimic, **Next** trece prin toate ieșirile, una câte una, și le poți testa pe fiecare.
Ieșirile 1–8 sunt farurile față (AL, TFL, SML, FL), deci nu au legătură cu ce cauți.

Atenție: mânerele **interioare** fac parte din iluminarea ambientală (module LIN). Acelea se controlează din
Ambient config, nu de aici. Aplicația aceasta e pentru luminile de pe ieșirile BDC: de regulă pragurile și
iluminarea exterioară a mânerelor (welcome light).

## Cum funcționează

Folosește aceleași comenzi pe care Ambient config (`strobe.js`) le trimite deja la BDC_G05:

| Pas | Cerere |
|---|---|
| starea ieșirilor | `22 E3B9` (`22 4500` pe BDC-uri mai vechi) |
| sesiunea extinsă | `10 03` |
| ieșirea n aprinsă | `2F E3B5 03 <n> 01` |
| reînnoire, la fiecare secundă | aceeași cerere |
| predată înapoi mașinii | `2F E3B5 00 <n> 00`, apoi `10 01` |

Dacă BDC-ul răspunde „bad length” (NRC 13), sunt încercate pe rând celelalte formate de înregistrare din Seat Lights,
iar cel acceptat se salvează. Dacă la Test se aprinde ieșirea vecină, numerotarea e corectată automat.

| Situație | Ce face aplicația |
|---|---|
| mașina încuiată și părăsită (10 s) | predă luminile mașinii și le reaprinde la descuiere |
| refuz temporar (de ex. „conditions not correct” în mers) | încearcă din nou la 2 s |
| refuz definitiv de 5 ori (not supported, out of range, security) | renunță la acea ieșire și afișează motivul |
| Stop all (din setările oricărei aplicații) | predă totul imediat |
| aplicația se oprește sau se blochează | nu mai trimite nimic, iar BDC-ul preia singur ieșirile după câteva secunde |

Setări: **Hold them** (oricând mașina e folosită / doar „ready to drive”, util la 45e, unde turația motorului nu
spune dacă mașina e pornită) și **Give back above** (o viteză peste care luminile sunt predate).

Cât timp un comutator e ON, BDC-ul stă într-o sesiune de diagnoză. Stinge-le înainte să folosești un tester sau
un tool de coding. Nu le folosi în același timp cu Seat Lights, Light Logger sau Strobe-ul din Ambient config.

## Instalare din MGU Store

MGU Store construiește aplicațiile din sursă. Aplicația trebuie deci să stea într-un repo GitHub în formatul
kit-ului [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps):

1. Fă un fork la `cauliflowermossgrape/idrive7-apps` pe contul tău GitHub.
2. Copiază `apps/sill_lights/` în fork (și opțional `kit/tools/test_sill_lights.js`), apoi fă commit și push.
3. În mașină: **MGU Store → Settings → Add source**, scrie `<contul-tău>/idrive7-apps`, ramura `main`.
4. Instalează **Sill Lights**. Store-ul instalează și GPU renderer-ul și Controller gate dacă lipsesc.

Teste fără mașină: `node kit/tools/test_sill_lights.js` (un BDC_G05 simulat).
Previzualizare: `python3 kit/tools/build.py --preview-only sill_lights` și
`node kit/tools/preview.js dist/sill_lights out wait=3 render BTN_FIND wait=2 render`.

## Avertismente

Experimental. Folosești aplicația pe propriul risc. Iluminarea exterioară a mânerelor ținută aprinsă în mers
poate să nu fie permisă de legislația rutieră. Pentru asta există setarea **Give back above**.
Nu e afiliată cu BMW. MIT, ca restul kit-ului.
