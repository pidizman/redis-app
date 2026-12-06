# Mini Arena — online piškvorky

Jednoduchá hra pro dva hráče. Hra komunikuje přes WebSockety, stav místností ukládá do Redisu a lze ji spustit jako více aplikačních replik v Kubernetes/Rancher.

## Spuštění lokálně

Požadavky: Docker a Docker Compose.

```bash
docker compose up --build
```

Otevři <http://localhost:3000> ve dvou oknech nebo na dvou zařízeních. Jeden hráč vytvoří místnost a druhý se připojí pomocí šestimístného kódu.

Bez Dockeru lze použít lokální Redis:

```bash
npm install
REDIS_HOST=127.0.0.1 npm start
```

## Nasazení v Kubernetes / Rancheru

1. Nahraj projekt do GitHub repozitáře a pushni větev `main` (nebo tag začínající `v`). Workflow `.github/workflows/publish-image.yml` image automaticky sestaví a publikuje do GitHub Container Registry (GHCR). V nastavení repozitáře musí mít GitHub Actions povolené oprávnění zapisovat balíčky; workflow používá automatický `GITHUB_TOKEN`.
2. Po úspěšném běhu workflow najdeš balíček v GitHubu pod **Packages**; ověř, že má tag `main`. Nastav image jako **public**, aby ho Kubernetes mohl stáhnout bez přihlašovacího secretu. Pokud ho chceš nechat private, nastav v Rancheru `imagePullSecret` s oprávněním číst GHCR.
3. V `k8s/rancher.yaml` je aplikační image nastavena na `ghcr.io/pidizman/redis-app:main`. Změň heslo v `tictactoe-redis` secretu. Ingress je nastaven na `tictactoe.kube.sspu-opava.cz`; ověř, že DNS této domény směřuje na ingress controller clusteru, a nakonfiguruj TLS certifikát. YAML obsahuje přihlašovací údaj, před nasazením ho bezpečně ulož.
4. V Rancheru otevři cílový cluster/namespace a naimportuj upravený YAML, případně použij `kubectl apply -f k8s/rancher.yaml`.
5. Připoj ingress controller a TLS certifikát podle prostředí. Manifest používá třídu ingressu `nginx`; pokud cluster používá jinou, uprav `ingressClassName` nebo ho odeber.

Manifest vytvoří:

- dvě repliky aplikace, readiness/liveness sondy a interní Service;
- Redis 7 s AOF persistence, heslem a 2 GiB PVC;
- ingress na doméně `tictactoe.example.com`.

Při nasazení aplikace přes více replik se používá Redis adapter pro Socket.IO a cookie affinity na Ingressu, aby polling požadavky zůstaly na stejné replice; klient může přejít na WebSocket, pokud ho Ingress podporuje. Stav tahů se mění atomicky Redis Lua skriptem. Redis v tomto ukázkovém nasazení je jedna replika (bez vysoké dostupnosti). Pro produkční provoz zvaž spravovaný Redis/Redis Sentinel či Redis Cluster, zálohování PVC, TLS, limity a monitoring. Změny Kubernetes secretu se aplikují odděleně; při rotaci hesla je nutné bezpečně restartovat Redis i aplikaci.

## Struktura

- `server.js` — Express, Socket.IO, Redis adapter a atomické herní operace
- `public/` — české herní rozhraní
- `Dockerfile` a `docker-compose.yml` — lokální běh
- `k8s/rancher.yaml` — Kubernetes manifest pro Rancher

Místnosti se automaticky odstraní z Redisu po 12 hodinách nečinnosti.
