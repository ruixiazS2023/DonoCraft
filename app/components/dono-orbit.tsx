import { DonoIcon } from './dono-icon';

export function DonoOrbit() {
  return <div className="dono-orbit" aria-hidden="true">
    <span className="dono-orbit-ring" /><span className="dono-orbit-ring outer" />
    <span className="dono-orbit-dot" /><span className="dono-orbit-core"><DonoIcon size={48} /></span>
  </div>;
}
