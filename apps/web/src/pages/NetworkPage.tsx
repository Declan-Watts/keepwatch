import type { PortForward } from '@keepwatch/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useHostDetail, useHosts, useNetwork, useProbeNetwork } from '../api/queries';
import { Hoot } from '../components/Hoot';
import { ExposureTab, ForwardDetailSheet } from '../components/network/ExposureTab';
import { FirewallTab } from '../components/network/FirewallTab';
import { NetworkMap } from '../components/network/NetworkMap';
import { TrafficTab } from '../components/network/TrafficTab';
import { Shell } from '../components/Shell';
import { useAppContext } from '../context/AppContext';
import { networkGraph } from '../lib/networkTrace';

type NetworkTab = 'map' | 'exposure' | 'firewall' | 'traffic';

function parseTab(raw: string | null): NetworkTab {
  if (raw === 'exposure' || raw === 'firewall' || raw === 'traffic') return raw;
  return 'map';
}

export function NetworkPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = parseTab(searchParams.get('tab'));
  const { mode, showToast } = useAppContext();

  const { data: netRes, isLoading, refetch } = useNetwork();
  const { data: hosts = [] } = useHosts();
  const network = netRes?.status === 'ready' ? netRes.data : null;
  // Live ids differ from the demo ("nas:<name>"), so take the detail hosts from the topology itself.
  const pveId = network?.nodes.find((n) => n.kind === 'hypervisor')?.hostId;
  const nasId = network?.nodes.find((n) => n.kind === 'nas')?.hostId;
  const { data: pveDetail } = useHostDetail(pveId);
  const { data: nasDetail } = useHostDetail(nasId);
  const probeMutation = useProbeNetwork();

  const selectedForwardId = searchParams.get('forward');
  const setSelectedForwardId = (id: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (id) next.set('forward', id);
    else next.delete('forward');
    setSearchParams(next, { replace: true });
  };
  const graph = useMemo(() => (network ? networkGraph(network, hosts, mode === 'demo') : null), [network, hosts, mode]);
  const routes = searchParams.get('tab') === 'routes';
  const host = searchParams.get('host');
  const requested = searchParams.get('focus') ?? (host && network?.nodes.find((n) => n.hostId === host)?.id) ?? host;
  const focus = requested && graph?.names.has(requested) ? requested : null;
  const [pendingProbe, setScanning] = useState(false);
  const scanning = pendingProbe || Boolean(network?.probe?.running);
  useEffect(() => {
    if (!network?.probe?.running) return;
    const timer = window.setInterval(() => void refetch({ cancelRefetch: false }), 2000);
    return () => window.clearInterval(timer);
  }, [network?.probe?.running, refetch]);
  const [probeDone, setProbeDone] = useState(false);
  const scanTimerRef = useRef<number | null>(null);
  const doneTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (scanTimerRef.current !== null) window.clearTimeout(scanTimerRef.current);
      if (doneTimerRef.current !== null) window.clearTimeout(doneTimerRef.current);
    };
  }, []);

  const setTab = useCallback(
    (next: NetworkTab) => {
      setSearchParams(next === 'map' ? {} : { tab: next }, { replace: true });
    },
    [setSearchParams],
  );

  const selectedForward: PortForward | null = useMemo(() => {
    if (!network || !selectedForwardId) return null;
    return network.forwards.find((f) => f.id === selectedForwardId) ?? null;
  }, [network, selectedForwardId]);

  const handleTrace = useCallback(
    (key: string | null) => {
      setSearchParams({ ...(routes && { tab: 'routes' }), ...(key && { focus: key }) }, { replace: true });
    },
    [setSearchParams, routes],
  );

  const openMap = (key: string) => {
    setSearchParams({ focus: key }, { replace: true });
  };

  const handleRunProbe = useCallback(() => {
    if (scanning) return;
    if (doneTimerRef.current !== null) window.clearTimeout(doneTimerRef.current);
    setScanning(true);
    setProbeDone(false);

    if (mode === 'demo') {
      scanTimerRef.current = window.setTimeout(() => {
        probeMutation.mutate(undefined, {
          onError: () => {
            setScanning(false);
            showToast('alert', 'Probe failed');
          },
          onSuccess: (res) => {
            if (!res.started) {
              setScanning(false);
              showToast('alert', 'Probe unavailable');
              return;
            }
            setScanning(false);
            setProbeDone(true);
            showToast('radar', 'Outside probe finished', 'All forwards checked');
            doneTimerRef.current = window.setTimeout(() => setProbeDone(false), 2600);
          },
        });
      }, 900);
      return;
    }

    probeMutation.mutate(undefined, {
      onSuccess: (res) => {
        setScanning(false);
        if (res.started) {
          setProbeDone(true);
          showToast('radar', 'Outside probe started');
          doneTimerRef.current = window.setTimeout(() => setProbeDone(false), 2600);
        } else {
          showToast('alert', 'Probe unavailable', 'Collector offline');
        }
      },
      onError: () => {
        setScanning(false);
        showToast('alert', 'Probe failed');
      },
    });
  }, [scanning, mode, probeMutation, showToast]);

  const tabsNode = (
    <nav className="seg nw-tabs" aria-label="Network views">
      <button
        type="button"
        className={activeTab === 'map' && !routes ? 'on' : ''}
        aria-pressed={activeTab === 'map' && !routes}
        onClick={() => setSearchParams(focus ? { focus } : {}, { replace: true })}
      >
        Map
      </button>
      <button
        type="button"
        className={routes ? 'on' : ''}
        aria-pressed={routes}
        onClick={() => setSearchParams({ tab: 'routes', ...(focus && { focus }) }, { replace: true })}
      >
        Routes
      </button>
      <button type="button" className={activeTab === 'exposure' ? 'on' : ''} onClick={() => setTab('exposure')}>
        Exposure
      </button>
      <button type="button" className={activeTab === 'firewall' ? 'on' : ''} onClick={() => setTab('firewall')}>
        Firewall
      </button>
      <button type="button" className={activeTab === 'traffic' ? 'on' : ''} onClick={() => setTab('traffic')}>
        Traffic
      </button>
    </nav>
  );

  if (isLoading) {
    return (
      <Shell title="Network" tabs={tabsNode}>
        <div className="tile empty">
          <Hoot mood="thinking" size={56} />
          <b>Loading network…</b>
        </div>
      </Shell>
    );
  }

  if (!network || !graph) {
    return (
      <Shell title="Network" tabs={tabsNode}>
        <div className="soon-wrap">
          <div className="tile soon-card">
            <Hoot mood="sleepy" size={84} tone="light" />
            <h2>Collecting network</h2>
            <p>Waiting for topology and probes.</p>
          </div>
        </div>
      </Shell>
    );
  }

  const mapped = network.nodes.some((n) => n.kind !== 'internet') || network.forwards.length > 0;

  return (
    <Shell title="Network" tabs={tabsNode}>
      {activeTab === 'map' && !mapped && (
        <div className="soon-wrap">
          <div className="tile soon-card">
            <Hoot mood="sleepy" size={84} tone="light" />
            <h2>Nothing mapped yet</h2>
            <p>Hosts appear here as collectors report in.</p>
          </div>
        </div>
      )}

      {activeTab === 'map' && mapped && (
        <NetworkMap
          network={network}
          hosts={hosts}
          pveDetail={pveDetail}
          nasDetail={nasDetail}
          graph={graph}
          routes={routes}
          focusNodeId={focus ?? undefined}
          forwardOpen={Boolean(selectedForward)}
          onTrace={handleTrace}
          onSelectForward={(f) => setSelectedForwardId(f.id)}
          scanning={scanning}
        />
      )}

      {activeTab === 'exposure' && (
        <ExposureTab
          network={network}
          selectedForwardId={selectedForwardId}
          graph={graph}
          onTrace={openMap}
          onSelectForward={(f) => setSelectedForwardId(f.id)}
          scanning={scanning}
          probeDone={probeDone}
          onRunProbe={handleRunProbe}
        />
      )}

      {activeTab === 'firewall' && <FirewallTab network={network} />}

      {activeTab === 'traffic' && <TrafficTab network={network} />}

      <ForwardDetailSheet
        forward={selectedForward}
        graph={graph}
        onClose={() => setSelectedForwardId(null)}
        onTrace={openMap}
        onRunProbe={handleRunProbe}
        scanning={scanning}
      />
    </Shell>
  );
}
