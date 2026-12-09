import type { ReactNode } from 'react';
import { AppHeader } from './header';
import { WorkspaceProvider } from './workspace';
import './globals.css';

export const metadata = {
  title: 'Agent HQ',
  description: 'Agent Operations Platform',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ko">
      <body>
        <a className="skip" href="#content">
          본문으로 건너뛰기
        </a>
        <WorkspaceProvider>
          <AppHeader />
          <main id="content" tabIndex={-1}>
            {children}
          </main>
        </WorkspaceProvider>
      </body>
    </html>
  );
}
