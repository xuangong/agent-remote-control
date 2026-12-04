import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { HostOverview } from '../computers/HostOverview.js';
import { scrollParent } from '../computers/kept-place.js';
import type { ComputerTab } from '../../kernel/destinations.js';
import { computerPlaceOf, computerUrl, type ComputerPlace } from '../../kernel/computer-place.js';
import { usePhoneLayout } from '../../kernel/usePhoneLayout.js';
import type { ComputerServices } from './computer-services.js';
import { hostLabels } from '../../kernel/host-display.js';
import { HostPage } from './HostPage.js';
import { hostSummary, hostsState } from './host-summary.js';

export type { ComputerServices } from './computer-services.js';

/** Marks the history entry that opened a computer's page, so Back from it returns to the list of computers. */
const COMPUTER_ENTRY = 'agentRemoteComputer';

const readPlace = (): ComputerPlace => computerPlaceOf(new URL(location.href));
const placeKey = (place: ComputerPlace) => place.computer ? `${place.computer}:${place.tab}` : 'list';

/**
 * Settings > Computers: every computer with its state; a computer opens its own page. The address says which computer and which tab
 * (`computer`, `computerTab`), so a reload and a shared link land on the same page. Opening a computer is a history entry, so Back returns
 * to the list; choosing a tab replaces the entry. Each page and tab keeps its own scroll position, as the list does.
 */
export function ComputerSettings({ services, visible }: { services: ComputerServices; visible: boolean }) {
  const t = useTranslate();
  const phone = usePhoneLayout();
  const [place, setPlace] = useState(readPlace);
  const root = useRef<HTMLDivElement>(null);
  const scrolls = useRef(new Map<string, number>());
  const current = useRef(place); current.current = place;
  // The place the reader leaves keeps the scroll it had; the place it arrives at takes its own back.
  const go = (next: ComputerPlace) => {
    scrolls.current.set(placeKey(current.current), scrollParent(root.current)?.scrollTop ?? 0);
    setPlace(next);
  };
  useEffect(() => {
    const popped = () => go(readPlace());
    addEventListener('popstate', popped);
    return () => removeEventListener('popstate', popped);
  }, []);
  const open = (computer: string) => {
    history.pushState({ ...history.state, [COMPUTER_ENTRY]: computer }, '', computerUrl(new URL(location.href), { computer }));
    go({ computer, tab: 'overview' });
  };
  const choose = (tab: ComputerTab) => {
    history.replaceState(history.state, '', computerUrl(new URL(location.href), { computer: place.computer, tab }));
    go({ ...place, tab });
  };
  const back = () => {
    if (history.state?.[COMPUTER_ENTRY]) { history.back(); return; }
    history.replaceState(history.state, '', computerUrl(new URL(location.href), {}));
    go({ tab: 'overview' });
  };
  const host = services.hosts.find(item => item.id === place.computer);
  const key = host ? placeKey(place) : 'list';
  useLayoutEffect(() => {
    const scroller = scrollParent(root.current);
    if (scroller) scroller.scrollTop = scrolls.current.get(key) ?? 0;
  }, [key]);
  // Until the computers are known, an address that names one shows neither list nor page, so the list does not flash before the page.
  const waiting = Boolean(place.computer) && !services.loaded && !host;
  const state = hostsState(services.hosts);
  // The list stays mounted, hidden, while a computer's page is open: its figures, its pairing panel and its place come back as they were.
  return <div ref={root} className="lab-computers lab-settings-layout">
    <div hidden={Boolean(host) || waiting} className="lab-settings-layout">
      <HostOverview hosts={services.hosts} service={services.service} visible={visible && !host} compact={phone} onOpenHost={open}
        lead={<p className="lab-host-lead"><span className="lab-host-dot-lead" data-host-state={state} aria-hidden="true" />{hostSummary(services.hosts, services.loaded, t)}</p>} />
    </div>
    {host ? <HostPage host={host} label={hostLabels(services.hosts).get(host.id) ?? host.name} services={services} visible={visible} tab={place.tab} onTab={choose} onBack={back} /> : null}
  </div>;
}
