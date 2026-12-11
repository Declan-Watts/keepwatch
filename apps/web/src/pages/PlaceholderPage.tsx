import { Hoot } from '../components/Hoot';
import { Shell } from '../components/Shell';

interface PlaceholderPageProps {
  title: string;
  phase: 2 | 3 | 4;
}

export function PlaceholderPage({ title, phase }: PlaceholderPageProps) {
  return (
    <Shell title={title}>
      <div className="soon-wrap">
        <div className="tile soon-card">
          <Hoot mood="sleepy" size={84} tone="light" />
          <h2>{title}</h2>
          <p>Arrives in phase {phase}</p>
        </div>
      </div>
    </Shell>
  );
}
