import type { ConnectionView } from '@agent-hq/contracts';
import {
  CAPABILITY_CONTROLS,
  CAPABILITY_FEATURES,
  connectionLook,
  controlLook,
  SUPPORTED_LOOK,
  UNDECLARED_LOOK,
  UNSUPPORTED_LOOK,
} from '../../lib/status';
import { StatusBadge } from './status-badge';

/** What the connection's source declared it can observe and control (HQ-210). */
export function Capabilities({ connection }: { connection: ConnectionView }) {
  const caps = connection.capabilities;
  if (caps === null) {
    return (
      <div className="caps">
        <span className="sub">Capability · </span>
        <StatusBadge look={UNDECLARED_LOOK} />
      </div>
    );
  }
  const versions = [
    caps.adapterVersion === undefined ? null : `adapter ${caps.adapterVersion}`,
    caps.runtimeVersion === undefined ? null : `runtime ${caps.runtimeVersion}`,
  ].filter((v) => v !== null);
  return (
    <div className="caps">
      <div>
        <span className="sub">Capability · 관찰 </span>
        {CAPABILITY_FEATURES.map(([key, label]) => (
          <span key={key} className="cap">
            {label} <StatusBadge look={caps.features[key] ? SUPPORTED_LOOK : UNSUPPORTED_LOOK} />
          </span>
        ))}
      </div>
      <div>
        <span className="sub">Capability · 제어 (HQ 제어는 M5) </span>
        {CAPABILITY_CONTROLS.map(([key, label]) => (
          <span key={key} className="cap">
            {label} <StatusBadge look={controlLook(caps.controls[key])} />
          </span>
        ))}
      </div>
      {versions.length > 0 && <div className="sub versions">{versions.join(' · ')}</div>}
    </div>
  );
}

export function ConnectionList({ connections }: { connections: ConnectionView[] }) {
  if (connections.length === 0) return <p className="empty">등록된 Connection이 없습니다.</p>;
  return (
    <ul className="plain">
      {connections.map((c) => (
        <li key={c.connectionId}>
          <StatusBadge look={connectionLook(c.status)} />{' '}
          <span className="name">{c.displayName ?? c.adapterId}</span>{' '}
          <span className="sub">
            {c.runtime}
            {c.lastHeartbeatAt === null
              ? ' · heartbeat 없음'
              : ` · heartbeat ${new Date(c.lastHeartbeatAt).toLocaleTimeString('ko-KR')}`}
            {c.revokedAt !== null && ' · 폐기됨'}
          </span>
          <Capabilities connection={c} />
        </li>
      ))}
    </ul>
  );
}
