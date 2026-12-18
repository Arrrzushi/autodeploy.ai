# Autodeploy

[![Real run](https://github.com/Arrrzushi/autodeploy.ai/actions/workflows/real-run.yml/badge.svg)](https://github.com/Arrrzushi/autodeploy.ai/actions/workflows/real-run.yml)

A deploy pipeline drawn as a staircase of canal locks: a release only moves up when its tests, its components and its vulnerabilities pass your policy.

![A deploy held at the vulnerabilities gate, with the reason on a board above it](docs/held.jpg)

## What it does

Give it a public GitHub repository. It takes the code through six gates, always in the same order:

- Plan: fetches one exact commit, works out the stack, and uses your Dockerfile or writes one with a reason beside each line that matters.
- Build: builds the image and keeps the log and the image digest.
- Smoke test: starts the container with limits and checks that it answers on its health path and stays up.
- Inventory: lists every component in the image with Syft and checks the licences.
- Vulnerabilities: looks the image up with Trivy and compares the findings with the CISA list of vulnerabilities known to be exploited.
- Preview: runs the same image at an address you can open, and takes it down at the hour you chose.

A gate that does not open says why. A high finding can be allowed for a while, if someone writes a reason, a name and an end date. A release that passes every gate gets a signed, printable record. You can also search all runs for a component or a CVE number and see which releases contain it.

![A real run of a public Express app, released after every gate](docs/run.jpg)

## Try it without a server

The page works on its own with four sample runs, and it says so on screen. The components and vulnerabilities in them are real and public, looked up on 18 December 2026. The app, its logs, timings and digests are made up, because no container was built. Your policy, exceptions and signature checks run for real on that data.

```
npm run setup
npm run web
```

Then open http://127.0.0.1:8106.

## Build your own repositories

The API runs on your machine and needs these programs on the PATH:

- Node 22.18 or newer, and Git
- Docker, to build, smoke test and preview
- Syft, to list components
- Trivy, to find known vulnerabilities

```
npm run api
```

Open New deploy on the page and connect it to http://127.0.0.1:8206. If a program is missing, the page shows which one, and a run fails at the gate that needs it. It never counts as a pass.

No key or account is needed. Two things are optional, and `.env.example` explains both:

- PostgreSQL. Without it, runs are kept as files in `backend/data`. With it, set `DATABASE_URL` and run `npm run migrate --prefix backend` once. `docker compose --profile database up -d postgres` starts one, after you set `POSTGRES_PASSWORD`.
- A language model key, used only when a repository has no Dockerfile and no template fits. It is sent the names of the top-level files, not their contents.

Building a repository runs its code on your machine, inside Docker. Only build code you trust. The API listens on this machine only, and refuses to listen more widely until you set `AUTODEPLOY_TOKEN`.

## How the interesting part works

**One policy engine.** `shared/policy.ts` decides whether a gate opens. The server uses it on real runs and the page uses it on the sample runs, the slider on the front page and the policy editor, so what you see while editing is what the server will do. Evidence that is missing, unreadable or incomplete holds the gate.

**The lock.** `frontend/src/scene/model.ts` is a small simulation with no drawing in it. Water flows between chambers until they are level, a gate can only swing when both sides match, and the boat is pulled towards the furthest chamber it may enter. The state of the run only sets the goal, so a change halfway through simply changes where the water is heading. It is drawn on a canvas, and with reduced motion it goes straight to the result.

**The record.** A release record is a DSSE envelope signed with Ed25519. It holds the commit, image digest, a hash of the inventory, the policy, each finding with its decision, and each exception with its name and reason. The browser checks the signature itself with WebCrypto. Change one character and the check fails.

![A release record with its signature checked](docs/record.jpg)

**No shell.** Every outside program is started with a list of arguments, never with a command line put together from input, and with only the environment variables it needs. Repository addresses, branches, ports and paths are validated first, by the same code in the browser and on the server.

## Checks

```
npm test
npm run check
npm run build
```

These use small stand-ins for Docker, Syft and Trivy, so they run anywhere. They cover the order of the gates, held and failed runs, exceptions, signing and clean up.

```
npm run real-run
```

This one uses the real programs and needs the API running. It deploys public repositories from GitHub: two Express apps, a FastAPI app, a Go app, one with its own Dockerfile and one with a database. It counts the findings again from the file Trivy wrote, opens held gates with exceptions, visits each preview, tries to pass off a changed record and checks that no container is left behind. It also tries a broken health path, a repository with no app in it, a missing branch and a missing repository.

GitHub runs all of this on every push, then does one more deploy by clicking through the page in Chrome. See [the results](https://github.com/Arrrzushi/autodeploy.ai/actions/workflows/real-run.yml).

## Structure

- `shared/` policy, validation, scanner readers and records, used on both sides
- `backend/` the API, the pipeline and the Prisma schema
- `frontend/` the page, built with Vite, React and TypeScript
- `frontend/src/scene/` the lock: model, drawing and React wrapper
- `frontend/src/sample/` the sample runs
- `e2e/` the real run, through the API and through the page

`npm run build` writes a static site to `frontend/dist`. It uses relative paths, so any static host or folder will do. `docker compose up web` serves the same page with nginx.

## Licence

MIT, see [LICENSE](LICENSE). The fonts, Special Gothic and Sometype Mono, are under the SIL Open Font License. Their licence texts are in `frontend/src/fonts/`.
