// The Bot mode workspace and its sheets.
import { useHostLoads } from '../../features/computers/use-host-loads.js';
import { hostLabels, hostWithOs } from '../../kernel/host-display.js';
import { BotWorkspace } from '../../features/chats/BotWorkspace.js';
import { NewBotSheet } from '../../features/chats/NewBotSheet.js';
import { SessionConversationMount } from '../../conversation/SessionConversationSurfaces.js';
import type { RemoteHost } from '../../kernel/remote-host.js';
import { RemoveBotSheet } from '../../features/chats/RemoveBotSheet.js';
import type { AppScope } from '../types.js';
import { orderedGroups } from '../../kernel/assistant-groups.js';
import { memo } from 'react';
import { sameViewProps, useLatestCallbacks } from '../../kernel/view-props.js';
import { useKeyedCallback } from '../../kernel/keyed-callback.js';
import { useStableValue } from '../../kernel/stable-value.js';

/** The Bot mode workspace renders for what changed for it, not with every render of the Workbench (see sameViewProps). */
const ShellBotWorkspace = memo(BotWorkspace, sameViewProps);

/** `detailsBeside`: the details fit beside the conversation at the reader's panel widths (DesktopFrame.tsx); otherwise they wait to be opened. */
export function BotModeSurfaces({ scope, detailsBeside }: { readonly detailsBeside: boolean; readonly scope: Pick<AppScope, 'assistantNames' | 'baseUrl' | 'teamRoster' | 'botHandoff' | 'botRoster' | 'compactLayout' | 'createAgent' | 'creationUnavailableReason' | 'describeBot' | 'describeBotConversation' | 'directory' | 'navigation' | 'newBot' | 'openNewBot' | 'openSearch' | 'otherSessions' | 'pinToWindow' | 'projectSharedDirectory' | 'projectSharedRoster' | 'providerChoiceList' | 'providerId' | 'remoteHosts' | 'removingBot' | 'hostClient' | 'retainedHandoff' | 'selectHost' | 'selectProvider' | 'selectableHosts' | 'selectedBot' | 'selectedHost' | 'selectedProviderChoice' | 'sessionOptions' | 'setNewBot' | 'setRemovingBot' | 'setSessionOptions' | 'sharedWindow' | 'successionProgress' | 'transitioning' | 'windowMode' | 'windowWorkspace'> }) {
  const { hostClient, assistantNames, baseUrl, teamRoster, botHandoff, botRoster, compactLayout, createAgent, creationUnavailableReason, describeBot, describeBotConversation, directory, navigation, newBot, openNewBot, openSearch, otherSessions, pinToWindow, projectSharedDirectory, projectSharedRoster, providerChoiceList, providerId, remoteHosts, removingBot, retainedHandoff, selectHost, selectProvider, selectableHosts, selectedBot, selectedHost, selectedProviderChoice, sessionOptions, setNewBot, setRemovingBot, setSessionOptions, sharedWindow, successionProgress, transitioning, windowMode, windowWorkspace } = scope;
  const hostNames = hostLabels(remoteHosts);
  const rooms = useStableValue(teamRoster?.baseUrl === baseUrl ? teamRoster.teams.filter(team => !!team.room) : undefined);
  const hostName = useKeyedCallback((hostId: string) => remoteHosts.find(host => host.id === hostId)?.name ?? hostId, [remoteHosts]);
  const workspaceProps = useLatestCallbacks({ visible: !windowMode, covered: !!navigation.page, compact: !detailsBeside, scope: baseUrl, rooms, workspace: windowWorkspace,
    navigation, selected: selectedBot, roster: botRoster, projectRoster: projectSharedRoster, projectEveryone: projectSharedDirectory, directory: otherSessions,
    describeConversation: describeBotConversation, hostName, botInfo: describeBot,
    onNewBot: directory ? (groupId?: string) => openNewBot(groupId) : undefined, onSearch: openSearch,
    onPinToWindow: (place: { groupId: string; viewId: string }) => void pinToWindow(place.groupId, place.viewId) });
  const loads = useHostLoads(hostClient.hostStatus?.bind(hostClient), remoteHosts, !windowMode && newBot.open);
  return <>
    {botHandoff ? successionProgress : null}{retainedHandoff ? <div hidden {...{ inert: '' }}><SessionConversationMount mode="bot" active={false} descriptor={retainedHandoff} /></div> : null}
    <ShellBotWorkspace {...workspaceProps} />
    {removingBot && windowMode && sharedWindow?.id === removingBot.windowId && sharedWindow.views.some(view => view.id === removingBot.viewId) ? (() => {
      const view = sharedWindow.views.find(item => item.id === removingBot.viewId)!;
      return <RemoveBotSheet name={view.binding ? assistantNames.view(sharedWindow.id, view.id) : 'Session view'} window={sharedWindow} viewId={view.id}
        onCancel={() => setRemovingBot(undefined)}
        onRemove={() => { windowWorkspace.authority?.operate({ type: 'view.close', viewId: view.id }); setRemovingBot(undefined); }} />;
    })() : null}
    {!windowMode && directory && newBot.open ? <NewBotSheet open onClose={() => setNewBot({ open: false })}
      groups={orderedGroups(windowWorkspace.groups).map(group => ({ id: group.window.id, name: group.window.title }))} {...(newBot.groupId && orderedGroups(windowWorkspace.groups).some(group => group.window.id === newBot.groupId) ? { groupId: newBot.groupId } : {})}
      onGroupChange={groupId => setNewBot(current => { const { groupId: _was, ...rest } = current; return groupId ? { ...rest, groupId } : rest; })}
      hosts={selectableHosts.map(host => ({ id: host.id, name: host.id === 'local' ? host.name : hostWithOs(hostNames.get(host.id) ?? host.name, host as RemoteHost), disabled: host.online === false, ...(loads[host.id] ? { load: loads[host.id]! } : {}) }))} hostId={selectedHost.id}
      onHostChange={id => { const host = selectableHosts.find(item => item.id === id); if (host) selectHost(host as RemoteHost); }}
      providers={providerChoiceList.map(choice => ({ id: choice.selectionId, name: choice.displayName }))} providerId={selectedProviderChoice?.selectionId ?? ''} nativeProviderId={selectedProviderChoice ? providerId : ''} onProviderChange={selectProvider}
      directory={directory} options={sessionOptions} onOptionsChange={setSessionOptions} canBrowse={remoteHosts.find(host => host.id === selectedHost.id)?.access !== 'shared'}
      unavailableReason={windowWorkspace.sectionCreationState.state === 'unknown' ? 'A new group is not confirmed yet. Retry it in the roster first.' : creationUnavailableReason}
      starting={transitioning} failure={newBot.failure} onStart={() => void createAgent(true)} /> : null}
  </>;
}
