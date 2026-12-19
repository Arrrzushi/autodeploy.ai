import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import type { ExceptionDraft } from '../../../shared/policy.ts';
import { GATES, type GateId, type Run } from '../../../shared/types.ts';
import { count, download, GATE_NAME, gateTime, refName, standing, when } from '../data/format.ts';
import { useServerRun, useSession } from '../data/session.tsx';
import { deriveRun } from '../sample/derive.ts';
import { RECORDINGS, type Recording } from '../sample/recordings.ts';
import { useReplay } from '../sample/useReplay.ts';
import { sceneOf } from '../scene/goal.ts';
import { LockScene } from '../scene/LockScene.tsx';
import { Board } from '../ui/Board.tsx';
import { Evidence } from '../ui/Evidence.tsx';
import { Problem, SampleNote, useTitle, Waiting } from '../ui/Shell.tsx';
import { useNarrow } from '../ui/useNarrow.ts';

export default function RunDetail() {
  const { id = '' } = useParams();
  const { api, link } = useSession();
  const recording = RECORDINGS.find((r) => r.id === id);
  if (recording) return <SampleRun key={id} recording={recording} />;
  if (api) return <ServerRun key={id} id={id} />;
  if (link.state === 'connecting') {
    return (
      <div className="page">
        <Waiting what="the run" />
      </div>
    );
  }
  return <Missing />;
}

function Missing() {
  useTitle('Run not found');
  return (
    <div className="page">
      <Problem
        title="There is no such run here"
        action={
          <Link className="beam" to="/runs">
            All runs
          </Link>
        }
      >
        It may belong to a server this page is not connected to.
      </Problem>
    </div>
  );
}

function SampleRun({ recording }: { recording: Recording }) {
  const { policy, sampleExceptions, addSampleException } = useSession();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const exceptions = sampleExceptions[recording.id];
  const [now, setNow] = useState(() => new Date());
  const final = useMemo(() => deriveRun(recording, policy, exceptions ?? [], now), [recording, policy, exceptions, now]);
  const stopsAt = GATES.findIndex((g) => final.gates[g].status === 'held');
  const replay = useReplay(stopsAt < 0 ? GATES.length : stopsAt, params.has('play') ? { gate: 0, share: 0 } : null);
  const run = useMemo(
    () => (replay.playing ? deriveRun(recording, policy, exceptions ?? [], now, replay.moment) : final),
    [replay.playing, replay.moment, recording, policy, exceptions, now, final],
  );
  return (
    <RunView
      run={run}
      jump={replay.jump}
      note={<SampleNote />}
      controls={
        replay.playing ? (
          <button type="button" className="plain" onClick={replay.finish}>
            Skip to the end
          </button>
        ) : (
          <button type="button" className="plain" onClick={replay.start}>
            Replay the run
          </button>
        )
      }
      onException={(draft) => {
        addSampleException(recording.id, draft);
        setNow(new Date());
        return Promise.resolve();
      }}
      onStop={null}
      onSbom={null}
      openRecord={() => void navigate(`/runs/${recording.id}/record`)}
    />
  );
}

function ServerRun({ id }: { id: string }) {
  const { api, hosted, mayDecide } = useSession();
  const { data: run, error, reload } = useServerRun(id);
  const navigate = useNavigate();
  const [problem, setProblem] = useState<string | null>(null);
  const act = async (work: Promise<unknown>) => {
    setProblem(null);
    try {
      await work;
      reload();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'That did not work.');
    }
  };
  if (!run) {
    return (
      <div className="page">
        {error ? (
          <Problem
            title="The run could not be loaded"
            action={
              <button type="button" className="beam small" onClick={reload}>
                Try again
              </button>
            }
          >
            {error}
          </Problem>
        ) : (
          <Waiting what="the run" />
        )}
      </div>
    );
  }
  const moving = run.status === 'running' || run.status === 'queued';
  const stuckOnPolicy = run.gates.vulnerabilities.status === 'held' || run.gates.inventory.status === 'held';
  return (
    <RunView
      run={run}
      jump={0}
      note={error || problem ? <p className="stale">{problem ?? `This page may be out of date. ${error}`}</p> : null}
      controls={
        !mayDecide ? null : moving ? (
          <button type="button" className="plain" onClick={() => void act(api!.stop(id))}>
            Stop this run
          </button>
        ) : stuckOnPolicy ? (
          <button type="button" className="plain" onClick={() => void act(api!.recheck(id))}>
            Check against the policy again
          </button>
        ) : null
      }
      onException={
        mayDecide
          ? async (draft) => {
              await api!.addException(id, draft);
              reload();
            }
          : null
      }
      onStop={() => act(api!.stop(id))}
      screenshot={hosted?.api.screenshot(id)}
      onSbom={hosted ? null : () => act(api!.sbom(id).then((doc) => download(`${id}.spdx.json`, JSON.stringify(doc))))}
      openRecord={() => void navigate(`/runs/${id}/record`)}
    />
  );
}

interface RunViewProps {
  run: Run;
  jump: number;
  note: React.ReactNode;
  controls: React.ReactNode;
  onException: ((draft: ExceptionDraft) => Promise<void>) | null;
  screenshot?: string;
  onStop: (() => Promise<void>) | null;
  onSbom: (() => Promise<void>) | null;
  openRecord: () => void;
}

const PADDING: [number, number] = [112, 152];

function RunView({ run, jump, note, controls, onException, screenshot, onStop, onSbom, openRecord }: RunViewProps) {
  const { policy: today } = useSession();
  const policy = run.policy ?? today;
  const narrow = useNarrow();
  const title = run.subject ?? run.repoName;
  useTitle(title);
  const scene = useMemo(() => sceneOf(run), [run]);
  const current = GATES.find((g) => run.gates[g].status !== 'passed') ?? 'preview';
  // The evidence follows the boat until someone picks a gate.
  const [picked, setPicked] = useState<GateId | null>(null);
  const stuck = run.status === 'held' || run.status === 'failed';
  const shown = picked ?? (run.status === 'released' ? 'vulnerabilities' : current);
  const select = useCallback((g: GateId) => setPicked(g), []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a replay starts over, and so does the choice
    setPicked(null);
  }, [jump]);

  const move = (from: GateId, step: number) => {
    const next = GATES[(GATES.indexOf(from) + step + GATES.length) % GATES.length]!;
    select(next);
    document.getElementById(`tab-${next}`)?.focus();
  };
  const reasons = run.gates[current].reasons;

  return (
    <div className="run">
      <div className="run-head">
        <div>
          <h1 title={title}>{title}</h1>
          <p>
            {run.repoName}, {refName(run.ref)}
            {run.commit ? (
              <>
                {' at '}
                <code>{run.commit.slice(0, 7)}</code>
              </>
            ) : null}
            , started {when(run.createdAt)}
            {run.runner ? (
              <>
                {', on '}
                <a href={run.runner.url} target="_blank" rel="noreferrer">
                  GitHub Actions
                </a>
              </>
            ) : null}
          </p>
        </div>
        <div className="run-now">
          <p role="status">
            <Board status={run.status} size={26} /> {standing(run)}
          </p>
          <div className="run-controls">
            {controls}
            {run.status === 'released' ? (
              <button type="button" className="beam small" onClick={openRecord}>
                Release record
              </button>
            ) : null}
          </div>
        </div>
      </div>
      <div className="run-stage">
        <LockScene
          className="run-lock"
          camera={narrow ? 'follow' : 'fit'}
          waterline={0.862}
          padding={PADDING}
          goal={scene.goal}
          lamps={scene.lamps}
          held={scene.held}
          jumpKey={`${run.id}${jump}`}
          label={`The deploy as a boat in a staircase of six locks. ${standing(run)}.`}
          notice={
            stuck ? (
              <div className="gate-notice">
                <p>
                  <strong>{run.status === 'held' ? 'Held.' : 'Failed.'}</strong> {reasons[0]}
                </p>
                {shown !== current ? (
                  <button type="button" onClick={() => select(current)}>
                    {reasons.length > 1 ? `See all ${count(reasons.length, 'reason')}` : 'See the evidence'}
                  </button>
                ) : reasons.length > 1 ? (
                  <p>And {reasons.length - 1} more below.</p>
                ) : null}
              </div>
            ) : null
          }
        />
        <div className="gates" role="tablist" aria-label="Gates" style={narrow ? undefined : { paddingLeft: PADDING[0], paddingRight: PADDING[1] }}>
          {GATES.map((g) => {
            const state = run.gates[g];
            return (
              <button
                key={g}
                id={`tab-${g}`}
                type="button"
                role="tab"
                aria-selected={shown === g}
                aria-controls="evidence"
                tabIndex={shown === g ? 0 : -1}
                onClick={() => select(g)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowRight') move(g, 1);
                  else if (e.key === 'ArrowLeft') move(g, -1);
                }}
              >
                <Board status={state.status} size={16} />
                <span className="g-name">{GATE_NAME[g]}</span>
                <span className="g-state">{stateWord(state.status, gateTime(state))}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="evidence" id="evidence" role="tabpanel" aria-labelledby={`tab-${shown}`} tabIndex={-1}>
        {note}
        <h2>{GATE_NAME[shown]}</h2>
        <Evidence key={shown} run={run} gate={shown} policy={policy} onException={onException} screenshot={screenshot} onStop={onStop} onSbom={onSbom} />
      </div>
    </div>
  );
}

function stateWord(status: string, time: string | null): string {
  if (status === 'waiting') return 'Not reached';
  if (status === 'running') return 'Filling';
  const word = { passed: 'Passed', held: 'Held', failed: 'Failed' }[status] ?? status;
  return time ? `${word} in ${time}` : word;
}
