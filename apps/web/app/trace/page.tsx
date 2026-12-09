import { Suspense } from 'react';
import { TracePage } from './trace-page';

export default function Page() {
  // useSearchParams needs a Suspense boundary on a statically rendered route.
  return (
    <Suspense fallback={<p className="empty">불러오는 중…</p>}>
      <TracePage />
    </Suspense>
  );
}
