'use client';

import type { EventView } from '@agent-hq/contracts';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { parseEvent } from '../../../lib/stream';
import { EventDetail } from '../../components/event-detail';
import { DeveloperModeToggle, useDeveloperMode } from '../../developer-mode';
import { API } from '../../workspace';

const SEQUENCE = /^[1-9][0-9]{0,18}$/;

type State =
  | { kind: 'loading' }
  | { kind: 'found'; event: EventView }
  | { kind: 'missing' }
  | { kind: 'error'; message: string };

/** One stored event (HQ-307). Read through the event page API: the first event after n − 1. */
export function RawEventPage() {
  const { storeSequence } = useParams<{ storeSequence: string }>();
  const router = useRouter();
  const { on } = useDeveloperMode();
  const valid = SEQUENCE.test(storeSequence);
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    if (!on || !valid) return;
    let active = true;
    setState({ kind: 'loading' });
    const after = (BigInt(storeSequence) - 1n).toString();
    fetch(`${API}/events?after=${after}&limit=1`, { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body = (await response.json()) as { events?: unknown };
        const list: unknown[] = Array.isArray(body.events) ? (body.events as unknown[]) : [];
        const first = list[0];
        const event = first === undefined ? null : parseEvent(JSON.stringify(first));
        if (!active) return;
        setState(
          event !== null && event.storeSequence === storeSequence
            ? { kind: 'found', event }
            : { kind: 'missing' },
        );
      })
      .catch((error: unknown) => {
        if (active) {
          setState({
            kind: 'error',
            message: error instanceof Error ? error.message : String(error),
          });
        }
      });
    return () => {
      active = false;
    };
  }, [on, valid, storeSequence]);

  const back = (
    <p>
      <button type="button" className="link" onClick={() => router.back()}>
        ← 돌아가기
      </button>
    </p>
  );
  if (!on) {
    return (
      <>
        {back}
        <h1>원본 Event</h1>
        <p>원본 Event는 Developer Mode에서만 보여 줍니다.</p>
        <DeveloperModeToggle />
      </>
    );
  }
  return (
    <>
      {back}
      <h1>원본 Event #{valid ? storeSequence : '?'}</h1>
      <p className="sub">
        HQ가 저장한 값입니다. 수집할 때 마스킹·필드 제거를 거쳤고, 원문은 수집하지 않습니다.
      </p>
      {!valid ? (
        <p className="empty">올바른 Event 번호가 아닙니다.</p>
      ) : state.kind === 'loading' ? (
        <p className="empty">불러오는 중…</p>
      ) : state.kind === 'missing' ? (
        <p className="empty">이 번호의 Event가 없습니다.</p>
      ) : state.kind === 'error' ? (
        <p className="error" role="alert">
          조회 실패: {state.message}
        </p>
      ) : (
        <EventDetail event={state.event} />
      )}
    </>
  );
}
