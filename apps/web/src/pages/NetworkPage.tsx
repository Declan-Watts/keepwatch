import type { PortForward, VirtualHost } from '@keepwatch/shared';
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
import { shortSiteName, type TracedPath, tracePath } from '../lib/network';

type NetworkTab = 'map' | 'exposure' | 'firewall' | 'traffic';

function parseTab(raw: string | null): NetworkTab {
  if (raw === 'exposure' || raw === 'firewall' || raw === 'traffic') return raw;
  return 'map';
}

export function NetworkPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = parseTab(searchParams.get('tab'));
  const { mode, showToast } = useAppContext();

  const { data: netRes, isLoading } = useNetwork();
  const { data: hosts = [] } = useHosts();
  const network = netRes?.status === 'ready' ? netRes.data : null;
  // Live ids differ from the demo ("nas:<name>"), so take the detail hosts from the topology itself.
  const pveId = network?.nodes.find((n) => n.kind === 'hypervisor')?.hostId;
  const nasId = network?.nodes.find((n) => n.kind === 'nas')?.hostId;
  const { data: pveDetail } = useHostDetail(pveId);
  const { data: nasDetail } = useHostDetail(nasId);
  const probeMutation = useProbeNetwork();

  const [selectedForwardId, setSelectedForwardId] = useState<string | null>(() => searchParams.get('forward'));
  const [traceReq, setTraceReq] = useState<{ targetNodeId: string; vhost?: VirtualHost } | null>(null);
  const [scanning, setScanning] = useState(false);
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

  const tracedPath: TracedPath | null = useMemo(() => {
    if (!network || !traceReq) return null;
    return tracePath(network, traceReq.targetNodeId, { vhost: traceReq.vhost });
  }, [network, traceReq]);

  const handleTrace = useCallback(
    (targetNodeId: string, vhost?: VirtualHost) => {
      setSelectedForwardId(null);
      setTraceReq({ targetNodeId, vhost });
      if (activeTab !== 'map') {
        setTab('map');
      }
    },
    [activeTab, setTab],
  );

  const handleTraceVhost = useCallback(
    (vhost: VirtualHost) => {
      const [upHostRaw] = vhost.upstream.split(':');
      const targetNodeId = upHostRaw === 'homeassistant' ? 'home' : (upHostRaw ?? 'edge');
      handleTrace(targetNodeId, vhost);
    },
    [handleTrace],
  );

  const handleRunProbe = useCallback(() => {
    if (scanning) return;
    setScanning(true);
    setProbeDone(false);

    if (mode === 'demo') {
      scanTimerRef.current = window.setTimeout(() => {
        probeMutation.mutate(undefined, {
          onSettled: () => {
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
    <nav className="seg" aria-label="Network views">
      <button type="button" className={activeTab === 'map' ? 'on' : ''} onClick={() => setTab('map')}>
        Map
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

  if (!network) {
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

  const mapped = network.nodes.some((n) => n.kind !== 'internet');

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
          tracedPath={tracedPath}
          onTrace={handleTrace}
          onClearTrace={() => setTraceReq(null)}
          onSelectForward={(f) => setSelectedForwardId(f.id)}
          scanning={scanning}
        />
      )}

      {activeTab === 'exposure' && (
        <ExposureTab
          network={network}
          selectedForwardId={selectedForwardId}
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
        network={network}
        onClose={() => setSelectedForwardId(null)}
        onTraceVhost={(v) => {
          handleTraceVhost(v);
          showToast('route', `Tracing ${shortSiteName(v.host)}`);
        }}
        onRunProbe={handleRunProbe}
        scanning={scanning}
      />
    </Shell>
  );
}
