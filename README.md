<p><picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/climb-still.webp">
  <img src="docs/climb.webp" alt="A small yellow boat climbs a staircase of six canal locks named Plan, Build, Smoke test, Inventory, Vulnerabilities and Preview">
</picture></p>

# Autodeploy

Every release is a small yellow boat. It goes live only if it gets through six locks, and no gate opens until its check has passed.

<!-- LIVE LINK -->
**Try it:** `npm run setup && npm run web`, then open http://127.0.0.1:8106. It works without a server, on four sample runs.

## Locks 1 and 2: the boat gets its cargo

It arrives empty, with one commit. **Plan** works out how to build it, and writes a Dockerfile if there is none. **Build** turns it into an image. That is the green crate.

<p><picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/cargo-still.webp">
  <img src="docs/cargo.webp" alt="The empty boat rises through the Plan and Build locks, and a green crate lands on its deck as it leaves Build">
</picture></p>

## Locks 3 and 4: does it float, and what is on board?

**Smoke test** starts the app and knocks on its door.

<p><img src="docs/smoke.webp" alt="Three checks passed: the health path answered 200, the front page answered 200, and the container stayed up"></p>

**Inventory** opens the crate and lists every part inside, so you can ask for any of them by name.

<p><img src="docs/inventory.webp" alt="The inventory lists 110 components. A search for lodash finds version 4.17.21, with an MIT licence"></p>

## Lock 5: the gate that stays shut

One of those parts has a known hole. The water stops, a red board goes up, and it says why.

You set the rule. Ask it to hold only critical findings, and the gate opens. Change your mind, and the boat comes back down.

<p align="center"><picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/held-still.webp">
  <img src="docs/held.webp" width="700" alt="The boat is held because of CVE-2026-4800 in lodash. The slider moves from High to Critical, the gate opens and the boat sails on. The slider moves back and the boat returns">
</picture></p>

## Lock 6: open water

The same image starts at an address you can open. The boat has arrived.

<p><img src="docs/run.jpg" alt="A real run of a public Express app. All six gates passed and the boat is at the top, next to the lock keeper's house"></p>

<sub>This picture is a real run of a public Express app. The other screens here show the sample runs: their parts and vulnerabilities are real, but the app, its logs and its timings are made up. The moving pictures are sped up.</sub>

## The ship's papers

A boat that gets through carries a signed record: what was built, what was in it, and who allowed what. Change one character and the signature no longer fits.

<p align="center"><picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/papers-still.webp">
  <img src="docs/papers.webp" width="620" alt="The signature on a sample record is checked and matches. One character of the commit is changed, and the next check says the record was changed after it was signed">
</picture></p>

## How one lock works

<p><picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/lock-still.svg">
  <img src="docs/lock.svg" width="840" alt="One lock, seen from the side. 1. The water rises while the step works and carries its evidence up. 2. Your rules say what is allowed. 3. The gate opens when the two agree. If evidence is missing, it stays shut">
</picture></p>

[The longer version](docs/how-it-works.md) has every gate, the policy engine, the signature and the hosted mode.

## Send up your own boat

You need Node 22.18 or newer, Git, Docker, [Syft](https://github.com/anchore/syft) and [Trivy](https://github.com/aquasecurity/trivy). No account and no key.

```
npm run setup
npm run api
npm run web
```

Run the last two in separate terminals. On the page, choose New deploy and connect it to http://127.0.0.1:8206.

**Building a repository runs its code on your machine, inside Docker. Only build code you trust.**

## Built with

TypeScript, React and Vite for the page, with the locks drawn on a canvas. Express, Docker, Syft and Trivy behind it. PostgreSQL if you want it.

## Not tested yet

The same page can also run online for free, on Vercel, Neon and GitHub Actions. That [hosted mode](docs/how-it-works.md#hosted-mode) is written and tested with stand-ins, but **it has never run on the real services**. The pipeline you run yourself has: [GitHub runs it with real programs on every push](https://github.com/Arrrzushi/autodeploy.ai/actions/workflows/real-run.yml).

## Licence

MIT, see [LICENSE](LICENSE). The fonts, Special Gothic and Sometype Mono, are under the SIL Open Font License, with their texts in `frontend/src/fonts/`.
