# Backlog etapu B — nieblokujące obserwacje z review

Zebrane z rundy 7 review (delta `1fc90e9..954c488`, HEAD scalony do main jako
`1535387`). Żadna z pozycji nie jest regresją ani blokerem — to niepełne
osiągnięcie celu poprawek albo kosmetyka. Do podjęcia przy okazji etapu C albo
osobnej rundy sprzątającej.

1. **Pojemność wiadra tokenów vs globalna kolejka** — `session.rs` /
   `hub.rs`: wiadro ma pojemność równą `DATAGRAM_RATE_LIMIT` (120), a
   `HUB_QUEUE_CAPACITY` to 128; pojedynczy burst z pełnego wiadra zajmuje
   ~94% kolejki. Rozważyć pojemność burstu mniejszą niż porcja na sekundę.
2. **Dwa limitery o różnej mechanice** — przesuwne wiadro sesji dopuszcza
   do 240 datagramów w niekorzystnej sekundzie, a stałe okno huba odrzuca
   nadmiar dopiero po kolejce; do 120 wpisów kolejki może iść na marne.
   Ujednolicić mechanikę albo usunąć limiter huba po przeniesieniu limitu
   do sesji.
3. **Stempel czasu wiadra przy drenażu** — wiadro stempluje czas odbioru z
   pętli sesji, nie czas przybycia datagramu; po stallu pętli (do 5 s)
   drenaż może zużyć tokeny na najstarsze datagramy i odrzucić najświeższe
   wejścia. Niska pewność skutku (zależy od bufora quinn).
4. **`detach` nie czyści `pause_by`** — pozostający gracz lub wracający po
   reconnectcie może zobaczyć pauzę przypisaną slotowi, którego już nie ma.
   Kosmetyka.
5. **Alokacja przed limitem** — `payload.to_vec()` wykonuje się przed
   sprawdzeniem budżetu wiadra; powódź ponad limit nadal alokuje i kopiuje.
   Przenieść pobranie tokenu przed kopię.
6. **Deadline reconnectu liczony przy dequeue** — `HubCommand` nie niesie
   `received_at`; Hello zakolejkowane pod koniec karencji może zostać
   odrzucone przez opóźnienie serwera. Wymaga ~60 s stalla pętli, skutek
   łagodny (świeże `Welcome`). Świadomie odłożone w rundzie 6.
