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

## Hosted mode

The same page can be online with a real backend, at no cost. The page and a small API run on Vercel, the runs are kept in a Neon PostgreSQL database, and each run gets its own machine from GitHub Actions, where the same pipeline uses real Docker, Syft and Trivy. This has not been deployed yet. What was tested, and what was not, is at the end of this section.

What people can do there:

- Visitors start one of five repositories on a list, each at one fixed commit, and watch the gates. They can read every run, search, check signatures and try out policy changes.
- The owner signs in with `AUTODEPLOY_TOKEN` on the New deploy page. Only the owner can start another public repository, write an exception, save the policy or stop a run.

**Why visitors cannot enter any address.** GitHub lists what Actions should not be used for in its [terms for additional products](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features). Two of the points are using it as part of a serverless application, and using GitHub's machines for work unrelated to the software project of the repository. Building whatever strangers send in comes too close to both, and could cost the owner the account. The listed repositories are the ones this project already tests itself with. After a run of one reaches a verdict, visitors see that run for 24 hours instead of starting another. This is our reading of the terms, not legal advice, and even the list is not certain to be fine. Set `HOSTED_PER_VISITOR=0` to leave all starts to the owner. The owner should keep to their own repositories and ones used to test this project.

**What happens in a run.**

- The API checks the limits, stores the run and starts `.github/workflows/hosted-run.yml`.
- The job proves which job it is with an identity that GitHub signs. The API accepts only this workflow, on `main`, in the exact GitHub run it started, and gives it a token for this one run. That happens once, before any outside code runs. The token stops working when the run ends, or after 30 minutes.
- The job reports each gate with its log and evidence. The page asks for what is new every few seconds.
- The API checks the size and shape of everything, works out the smoke test result, the inventory hash and the known exploited findings itself, and applies the policy. The job decides nothing.

**What the job can reach.** It has no repository secrets, no signing key, no database address and no right to read or change anything on GitHub. Its one permission is to ask for the signed identity. Someone who breaks out of the container still controls that one machine until it is erased, and can send false evidence for that one run.

**The preview does not stay up.** The machine is erased when the job ends, and there is no tunnel to it. The gate starts the image again, asks it for its front page, and keeps the status, the start of the answer and a picture. The page says that there is no address to open.

**What the signature means.** Only the API signs. The record names the GitHub job and says that the job reported the evidence and the API did not see the image itself.

**Limits.** By default 2 new runs per visitor and 10 in total in 24 hours, 2 at the same time, and 200 MB per repository. They are counted in the database, so every copy of the API sees the same numbers. A run is closed when no machine came within 10 minutes, when it has been silent for 3, or after 30. There is no timer on a free serverless host, so this happens when somebody next opens the page. The workflow also stops itself after 25 minutes. Visitor addresses are stored only as a keyed hash. The newest 200 runs are kept.

### Setting it up

- Push the code to `main` first, because GitHub only starts workflows it finds there.
- Create a Neon project on the free plan. Copy the pooled address and the direct one.
- Create a fine-grained GitHub token for this repository only, with "Actions: read and write" and an end date. It starts and cancels the workflow.
- Make a signing key with `npm run keygen --prefix backend`, and a long random owner token.
- Import the repository in Vercel on the Hobby plan, with the root folder as it is. `vercel.json` has the build settings.
- Add `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `AUTODEPLOY_TOKEN`, `AUTODEPLOY_SIGNING_KEY` and `HOSTED_GITHUB_TOKEN`, for Production only. `.env.example` explains them, and the optional limits.
- Deploy. A production build also updates the database tables. If a setting is missing, `/api/status` names it.

Never add a secret to `hosted-run.yml`, and never let a cloud account or a package registry trust that workflow.

Vercel Hobby is for personal, non-commercial use. When a free limit of Vercel or Neon is used up, the site can stop answering until the limit resets.

### What was tested

- The API against a real PostgreSQL, with a stand-in for GitHub: forged, expired and replayed identities, two jobs claiming one run, repeated and missing reports, oversized and misshapen input, limits across two copies of the API, stuck runs and signing.
- The job program from start to finish with stand-ins for Git, Docker, Syft and Trivy, and the page in Chrome as a visitor and as the owner.
- Not yet: a job started by GitHub itself, its real signed identity, and a deployment on Vercel and Neon. `npm run hosted-run` runs the job with the real programs for all five repositories. It is part of the checks on GitHub, but has not run there yet.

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

These use small stand-ins for Docker, Syft and Trivy, so they run anywhere. They cover the order of the gates, held and failed runs, exceptions, signing and clean up. The tests of the hosted API need a PostgreSQL server and are skipped without one. Set `TEST_DATABASE_URL` to a server on which they may create and drop databases.

```
npm run real-run
```

This one uses the real programs and needs the API running. It deploys public repositories from GitHub: two Express apps, a FastAPI app, a Go app, one with its own Dockerfile and one with a database. It counts the findings again from the file Trivy wrote, opens held gates with exceptions, visits each preview, tries to pass off a changed record and checks that no container is left behind. It also tries a broken health path, a repository with no app in it, a missing branch and a missing repository.

GitHub runs all of this on every push, then does one more deploy by clicking through the page in Chrome. See [the results](https://github.com/Arrrzushi/autodeploy.ai/actions/workflows/real-run.yml).

## Structure

- `shared/` policy, validation, scanner readers and records, used on both sides
- `backend/` the API, the pipeline and the Prisma schema
- `backend/src/hosted/` the hosted mode: its API, the job that GitHub runs, and the build for Vercel
- `frontend/` the page, built with Vite, React and TypeScript
- `frontend/src/scene/` the lock: model, drawing and React wrapper
- `frontend/src/sample/` the sample runs
- `e2e/` the real run, through the API and through the page

`npm run build` writes a static site to `frontend/dist`. It uses relative paths, so any static host or folder will do. `docker compose up web` serves the same page with nginx.

## Licence

MIT, see [LICENSE](LICENSE). The fonts, Special Gothic and Sometype Mono, are under the SIL Open Font License. Their licence texts are in `frontend/src/fonts/`.
