import { useEffect, useId, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { thresholdPolicy } from '../../../shared/policy.ts';
import { GATES, type Severity } from '../../../shared/types.ts';
import { count, GATE_NAME } from '../data/format.ts';
import { searchRuns } from '../data/search.ts';
import { useSampleRuns, useSession } from '../data/session.tsx';
import { deriveRun } from '../sample/derive.ts';
import { FRONT_PAGE_RUN } from '../sample/recordings.ts';
import { useReplay } from '../sample/useReplay.ts';
import { sceneOf } from '../scene/goal.ts';
import { LockScene } from '../scene/LockScene.tsx';
import { Board } from '../ui/Board.tsx';
import { standing } from '../data/format.ts';
import { useNarrow } from '../ui/useNarrow.ts';
import { RecordSample } from '../ui/RecordSample.tsx';

const STOPS: { level: Severity | null; label: string; says: string }[] = [
  { level: null, label: 'Never', says: 'nothing' },
  { level: 'critical', label: 'Critical', says: 'critical' },
  { level: 'high', label: 'High', says: 'high or critical' },
  { level: 'medium', label: 'Medium', says: 'medium or worse' },
  { level: 'low', label: 'Low', says: 'low or worse' },
];
const VULNERABILITIES = GATES.indexOf('vulnerabilities');
const NO_PADDING: [number, number] = [120, 150];

const KEEPS: Record<(typeof GATES)[number], { opens: string; keeps: string }> = {
  plan: {
    opens: 'The stack is known and there is a Dockerfile, yours or one written from a template.',
    keeps: 'The commit, and the Dockerfile with a reason beside each line that matters.',
  },
  build: { opens: 'The image builds from that one commit.', keeps: 'The full build log and the image digest.' },
  smoke: { opens: 'The container starts, stays up and answers on its health path.', keeps: 'Every request, what was expected and what came back.' },
  inventory: { opens: 'Every component is listed and none carries a licence you refuse.', keeps: 'The list as an SPDX file, and its hash.' },
  vulnerabilities: { opens: 'Each known vulnerability is allowed by your policy, or has a reason, a name and an end date.', keeps: 'Each finding, the version that fixes it and the decision.' },
  preview: { opens: 'The same image runs at an address you can open.', keeps: 'The address and the hour it will be taken down.' },
};

/** On a hosted site the machine is erased after each run, so no address is kept. */
const HOSTED_PREVIEW = { opens: 'The same image starts again and answers.', keeps: 'On your own server, its address. On this site, its answer and a picture, because the machine is erased.' };

export default function Landing() {
  const { hosted } = useSession();
  useEffect(() => {
    document.title = 'Autodeploy: nothing reaches production until the water is level';
  }, []);
  return (
    <div className="landing">
      <Hero />
      <section className="schedule">
        <h2>Six gates, always in this order</h2>
        <ol>
          {GATES.map((id) => {
            const gate = hosted && id === 'preview' ? HOSTED_PREVIEW : KEEPS[id];
            return (
              <li key={id}>
                <h3>{GATE_NAME[id]}</h3>
                <p>
                  <strong>Opens when</strong> {lower(gate.opens)}
                </p>
                <p>
                  <strong>Keeps</strong> {lower(gate.keeps)}
                </p>
              </li>
            );
          })}
        </ol>
      </section>
      <AskWhatShipped />
      <section className="proof">
        <div className="proof-text">
          <h2>A release record anyone can check</h2>
          <p>
            A run that passes every gate gets one page: the commit, the image digest, the inventory hash, each finding, each exception and who approved it. The page is
            signed with an Ed25519 key.
          </p>
          <p>Try it on this sample. The check runs in your browser, without asking a server. Change one character and it fails.</p>
        </div>
        <RecordSample />
      </section>
      <section className="run-it">
        <div>
          <h2>Run it on your own machine</h2>
          {hosted ? (
            <p>
              This site runs the gates on GitHub machines for <Link to="/new">a short list of repositories</Link>. To build your own, run the server on your machine. Previews then stay
              up, and are only reachable from there.
            </p>
          ) : (
            <p>
              The gates need a server that can start containers, so this page alone cannot build your repository. The server runs on your machine, and previews are only
              reachable from there.
            </p>
          )}
          <dl className="needs">
            <div>
              <dt>Docker</dt>
              <dd>builds the image, runs the smoke test and the preview</dd>
            </div>
            <div>
              <dt>Syft</dt>
              <dd>lists the components in the image</dd>
            </div>
            <div>
              <dt>Trivy</dt>
              <dd>looks up known vulnerabilities</dd>
            </div>
            <div>
              <dt>Node 22 and Git</dt>
              <dd>run the server and fetch your commit</dd>
            </div>
          </dl>
          <p>PostgreSQL is optional. Without it, runs are kept as files. No account and no API key is needed.</p>
        </div>
        <div className="code">
          <pre>
            <code>{`git clone https://github.com/Arrrzushi/autodeploy.ai.git
cd autodeploy.ai/backend
npm install
npm start`}</code>
          </pre>
          <p>
            Then <Link to="/new">connect this page to it</Link>.
          </p>
        </div>
      </section>
      <footer className="foot">
        <p>Autodeploy is open source under the MIT licence.</p>
        <a href="https://github.com/Arrrzushi/autodeploy.ai">Source on GitHub</a>
      </footer>
    </div>
  );
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

function Hero() {
  const narrow = useNarrow();
  const id = useId();
  const [stop, setStop] = useState(2);
  const choice = STOPS[stop]!;
  const policy = useMemo(() => thresholdPolicy(choice.level), [choice.level]);
  const now = useMemo(() => new Date(), []);
  const final = useMemo(() => deriveRun(FRONT_PAGE_RUN, policy, [], now), [policy, now]);
  const passes = final.status === 'released';
  // The page opens with the boat already part way up, and lets it reach the gate.
  const replay = useReplay(passes ? GATES.length : VULNERABILITIES, { gate: 3, share: 0.25 });
  const run = replay.playing ? deriveRun(FRONT_PAGE_RUN, policy, [], now, replay.moment) : final;
  const scene = useMemo(() => sceneOf(run), [run]);
  const reasons = final.gates.vulnerabilities.reasons;

  return (
    <section className="hero">
      <div className="hero-words">
        <h1>Nothing reaches production until the water is level.</h1>
        <p>
          Autodeploy builds your repository, tests it, lists every component and checks it against your policy. Each gate opens only when its step has passed.
        </p>
        <p className="hero-actions">
          <Link className="beam" to={`/runs/${FRONT_PAGE_RUN.id}?play`}>
            Watch the full run
          </Link>
          <Link className="plain" to="/new">
            Deploy a repository
          </Link>
        </p>
      </div>
      <LockScene
        className="hero-lock"
        camera={narrow ? 'follow' : 'fit'}
        waterline={0.775}
        padding={NO_PADDING}
        goal={scene.goal}
        lamps={scene.lamps}
        held={scene.held}
        label={`A boat in a staircase of six locks. ${standing(run)}.`}
        signs={GATES.map((g) => (
          <span key={g} className="name-sign">
            {GATE_NAME[g]}
          </span>
        ))}
        notice={
          <p className="gate-notice">
            <strong>Held.</strong> {reasons[0]}
            {reasons.length > 1 ? ` And ${reasons.length - 1} more.` : ''}
          </p>
        }
      />
      <div className="rule-board">
        <label htmlFor={id}>Hold the boat when a vulnerability is rated</label>
        <div className="gauge">
          <input
            id={id}
            type="range"
            min={0}
            max={STOPS.length - 1}
            step={1}
            value={stop}
            aria-valuetext={choice.level ? `${choice.label} or worse` : 'Never hold'}
            onChange={(e) => {
              setStop(Number(e.target.value));
              replay.finish();
            }}
          />
          <div className="gauge-marks" aria-hidden="true">
            {STOPS.map((s, i) => (
              <span key={s.label} className={i === stop ? 'on' : ''}>
                {s.label}
              </span>
            ))}
          </div>
        </div>
        <p className="rule-result" role="status">
          <Board status={passes ? 'passed' : 'held'} size={22} />
          <span>
            <strong>{passes ? 'Let through.' : 'Held.'}</strong>{' '}
            {passes
              ? `${choice.level ? `No finding is rated ${choice.says}` : 'The policy holds nothing'}, so all ${FRONT_PAGE_RUN.findings.length} go on the release record.`
              : `${count(reasons.length, 'finding is', 'findings are')} rated ${choice.says}.`}
          </span>
        </p>
        <p className="rule-note">Sample run of a small Node app. The findings are real advisories, judged by the same code the server uses.</p>
      </div>
    </section>
  );
}

function AskWhatShipped() {
  const { policy } = useSession();
  const runs = useSampleRuns(policy);
  const [query, setQuery] = useState('lodash');
  const id = useId();
  const hits = query.trim() === '' ? [] : searchRuns(runs, query).filter((h) => h.components.length > 0);
  const released = hits.filter((h) => h.run.status === 'released').length;
  return (
    <section className="ask">
      <div>
        <h2>Did we ship it?</h2>
        <p>
          That is the first question when a vulnerability makes the news, and since{' '}
          <a href="https://eur-lex.europa.eu/eli/reg/2024/2847/oj">11 September 2026</a> makers of digital products sold in the EU have 24 hours to give a first warning when
          one is being exploited. Autodeploy keeps the inventory of every run, so you can ask.
        </p>
      </div>
      <div className="ask-tool">
        <label htmlFor={id}>Component or vulnerability</label>
        <input id={id} type="search" value={query} placeholder="lodash@4.17.21" autoComplete="off" spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
        <ul aria-live="polite">
          {hits.map(({ run, components }) => (
            <li key={run.id}>
              <Board status={run.status} />
              <Link to={`/runs/${run.id}`}>{run.subject}</Link>
              <span>
                {components[0]!.name} {components[0]!.version}
                {components.length > 1 ? ` and ${components.length - 1} more` : ''}
              </span>
              <span>{standing(run)}</span>
            </li>
          ))}
        </ul>
        {hits.length === 0 ? (
          <p className="none">{query.trim() === '' ? 'Type a name, such as express, qs or CVE-2026-4800.' : 'None of the sample runs contains that.'}</p>
        ) : (
          <p className="none">
            {hits.length} of {runs.length} sample runs contain it. {released === 0 ? 'None of them was released.' : `${count(released, 'was', 'were')} released.`}
          </p>
        )}
      </div>
    </section>
  );
}
