# Redis Pod Lab

Malá demonstrační aplikace pro Redis a více aplikačních podů v Kubernetes. Hlavní stránka ukazuje živé počítadlo, Redis Stream, aktivní pody a rozložení HTTP požadavků.

## Co demo ukazuje

- **Sdílený stav mezi replikami:** všechny pody čtou a mění stejný Redis klíč.
- **Atomické zápisy:** Lua skript provede změnu počítadla a zápis události do Streamu jako jednu operaci.
- **Redis Stream:** počítadlo i poznámky všech návštěvníků se zobrazují v jednom společném feedu.
- **Více podů:** každá replika posílá heartbeat do Redisu. Tlačítko „Otestovat rozložení požadavků“ odešle sérii požadavků a ukáže, které pody je obsloužily.
- **Provozní stav:** aplikace zobrazuje stav Redisu, aktivní repliky a pod, který odpověděl na poslední API požadavek.

V Redis Streamu se drží posledních přibližně 200 událostí. Počítadlo a feed jsou společné pro všechny repliky.

## Lokální spuštění

Požadavky: Docker a Docker Compose.

```bash
docker compose up --build
```

Otevři <http://localhost:3000>. Lokální Compose spustí jednu aplikační instanci; více replik je nastavených v Kubernetes manifestu.

Bez Dockeru lze spustit aplikaci proti lokálnímu Redisu:

```bash
npm install
REDIS_HOST=127.0.0.1 npm start
```

## GitHub image

Workflow `.github/workflows/publish-image.yml` při pushi do větve `main` sestaví image a publikuje ji do `ghcr.io/pidizman/redis-app:main`. GHCR balíček musí být veřejný, nebo musí mít cluster nakonfigurovaný `imagePullSecret`.

## Nasazení v Kubernetes / Rancheru

1. V cílovém namespace musí existovat Secret `tictactoe-redis` s klíčem `password`. Pro nynější instalaci ponech existující Secret. Při čisté instalaci ho vytvoř v Rancheru zvlášť; skutečné heslo nevkládej do veřejného GitHub repozitáře. Redis i aplikace používají tento stejný Secret.
2. Ověř v GitHub Actions, že poslední workflow doběhl úspěšně a GHCR obsahuje veřejný tag `main`.
3. V Rancheru vyber cluster a namespace, otevři **Import YAML**, vlož obsah `k8s/rancher.yaml` z repozitáře a aplikuj ho. Manifest ponechává stávající Redis Secret beze změny.
4. Počkej na `redis` 1/1 a aplikaci 3/3 repliky. PVC `redis-data` musí být `Bound`.
5. Otevři <https://tictactoe.kube.sspu-opava.cz>. Pokud DNS nebo TLS v clusteru nejsou připravené, uprav Ingress podle školní infrastruktury.

Manifest záměrně ponechává Kubernetes prostředky pojmenované `tictactoe` a `redis`, aby se při opětovném importu aktualizoval existující deployment místo vytvoření druhé aplikace. Aplikační deployment používá tři repliky. Redis je ukázkově jedna replika s AOF a PVC, nikoliv vysoce dostupná produkční konfigurace.

Po nasazení můžeš ověřit sdílený stav otevřením stránky ve více oknech, změnou počítadla a přidáním poznámky. Potom spusť test rozložení požadavků; aktivní pody se mají ukázat v seznamu a u výsledků testu.

## API

- `GET /api/state` — počítadlo, stream událostí, aktivní pody
- `GET /api/pod` — identita obsluhujícího podu
- `POST /api/counter` — atomický přírůstek/úbytek (`{"delta":1}` nebo `{"delta":-1}`)
- `POST /api/reset` — vynulování počítadla a záznam do streamu
- `POST /api/notes` — vložení textové události do streamu
- `GET /healthz`, `GET /readyz` — Kubernetes sondy
