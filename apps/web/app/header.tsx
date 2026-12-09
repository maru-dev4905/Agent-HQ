'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { StreamState } from '../lib/stream';
import { useWorkspace } from './workspace';

const STREAM_TEXT: Record<StreamState, string> = {
  connecting: '실시간 연결 중…',
  live: '실시간 수신 중',
  reconnecting: '연결이 끊겨 다시 연결하는 중 (끊긴 동안의 Event는 이어서 받습니다)',
  'reset-needed':
    'Event 로그가 이 화면보다 짧아졌습니다 (DB 초기화 등). 처음부터 다시 불러와야 합니다',
};

/** Site header on every page: navigation, stream state and load errors. */
export function AppHeader() {
  const { stream, loadError, resetStream } = useWorkspace();
  const pathname = usePathname();
  return (
    <header className="site">
      <div className="bar">
        <p className="brand">
          <Link href="/">Agent HQ</Link>
        </p>
        <nav aria-label="주 메뉴">
          <Link href="/" aria-current={pathname === '/' ? 'page' : undefined}>
            Operations
          </Link>
        </nav>
      </div>
      <p className={`stream stream-${stream}`} role="status">
        {STREAM_TEXT[stream]}
        {stream === 'reset-needed' && (
          <button type="button" onClick={resetStream}>
            처음부터 다시 불러오기
          </button>
        )}
      </p>
      {loadError !== null && (
        <p className="error" role="alert">
          조회 실패: {loadError}
        </p>
      )}
    </header>
  );
}
